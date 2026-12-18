"""Fork (ACME Printworks): POST /api/v1/printers/{id}/plate-check-height moves the plate to a fixed Z for the
camera plate check, only when that is known to be safe."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import AsyncClient


def _client(state="FINISH", layers=40, nozzle="0.4", reached=None):
    c = MagicMock()
    c.send_gcode.return_value = True
    c.state = SimpleNamespace(
        state=state,
        total_layers=layers,
        layer_num=layers if reached is None else reached,
        nozzles=[SimpleNamespace(nozzle_diameter=nozzle)],
    )
    return c


async def _post(async_client, printer_id, query, client):
    with patch("backend.app.api.routes.printers.printer_manager") as pm:
        pm.get_client.return_value = client
        return await async_client.post(f"/api/v1/printers/{printer_id}/plate-check-height?{query}")


class TestPlateCheckHeight:
    @pytest.mark.asyncio
    async def test_absolute_move_after_a_print(self, async_client: AsyncClient, printer_factory):
        p = await printer_factory(name="P1")
        c = _client()
        r = await _post(async_client, p.id, "z=100", c)
        assert r.status_code == 200
        assert c.send_gcode.call_args[0][0].splitlines() == ["G90", "G1 Z100.00 F1200"]
        assert "M211" not in c.send_gcode.call_args[0][0]

    @pytest.mark.asyncio
    async def test_refuses_when_the_last_print_may_be_too_tall(self, async_client: AsyncClient, printer_factory):
        p = await printer_factory(name="P1")
        c = _client(layers=400)  # up to 129 mm with 0.32 mm layers
        r = await _post(async_client, p.id, "z=100", c)
        assert r.status_code == 409
        c.send_gcode.assert_not_called()

    @pytest.mark.asyncio
    async def test_bigger_nozzle_counts_thicker_layers(self, async_client: AsyncClient, printer_factory):
        p = await printer_factory(name="P1")
        c = _client(layers=150, nozzle="0.8")  # 150 x 0.64 + 1 = 97 mm
        r = await _post(async_client, p.id, "z=100", c)
        assert r.status_code == 409

    @pytest.mark.asyncio
    async def test_never_during_a_print(self, async_client: AsyncClient, printer_factory):
        p = await printer_factory(name="P1")
        for st in ("RUNNING", "PREPARE", "PAUSE"):
            c = _client(state=st)
            r = await _post(async_client, p.id, "z=100&home=true", c)
            assert r.status_code == 409
            c.send_gcode.assert_not_called()

    @pytest.mark.asyncio
    async def test_idle_needs_home(self, async_client: AsyncClient, printer_factory):
        p = await printer_factory(name="P1")
        c = _client(state="IDLE")
        r = await _post(async_client, p.id, "z=100", c)
        assert r.status_code == 409
        c.send_gcode.assert_not_called()
        with patch("backend.app.api.routes.printers.spawn_background_task") as spawn:
            r = await _post(async_client, p.id, "z=100&home=true", c)
            assert r.status_code == 200
            # Homing alone first; the move is a separate command after homing (the H3C dropped a combined one).
            assert c.send_gcode.call_args[0][0] == "G28"
            assert spawn.call_count == 1
            spawn.call_args[0][0].close()
        assert r.json()["move_after_s"] > 0

    @pytest.mark.asyncio
    async def test_move_after_home_sends_absolute_move(self):
        from backend.app.api.routes import printers as routes

        c = _client(state="IDLE")
        c.state.stg_cur = -1
        with patch.object(routes, "printer_manager") as pm, patch.object(routes.asyncio, "sleep", new=AsyncMock()):
            pm.get_client.return_value = c
            await routes._move_after_home(1, 100)
        assert c.send_gcode.call_args[0][0].splitlines() == ["G90", "G1 Z100.00 F1200"]

    @pytest.mark.asyncio
    async def test_move_after_home_skips_when_a_print_started(self):
        from backend.app.api.routes import printers as routes

        c = _client(state="RUNNING")
        with patch.object(routes, "printer_manager") as pm, patch.object(routes.asyncio, "sleep", new=AsyncMock()):
            pm.get_client.return_value = c
            await routes._move_after_home(1, 100)
        c.send_gcode.assert_not_called()

    @pytest.mark.asyncio
    async def test_unknown_height_refused(self, async_client: AsyncClient, printer_factory):
        p = await printer_factory(name="P1")
        c = _client(layers=0)
        r = await _post(async_client, p.id, "z=100", c)
        assert r.status_code == 409

    @pytest.mark.asyncio
    async def test_range(self, async_client: AsyncClient, printer_factory):
        p = await printer_factory(name="P1")
        for z in ("5", "300"):
            c = _client()
            r = await _post(async_client, p.id, f"z={z}", c)
            assert r.status_code == 400
            c.send_gcode.assert_not_called()


class TestPlateCheckHeightArchive:
    @pytest.mark.asyncio
    async def test_fine_layers_from_matching_archive(self, async_client: AsyncClient, printer_factory, db_session):
        from backend.app.models.archive import PrintArchive

        p = await printer_factory(name="P1")
        db_session.add(
            PrintArchive(
                printer_id=p.id, filename="a.3mf", file_path="a.3mf", file_size=1, total_layers=1800, layer_height=0.04
            )
        )
        await db_session.commit()
        c = _client(layers=1800)  # 1800 x 0.04 + 1 = 73 mm, not 577 mm
        r = await _post(async_client, p.id, "z=100", c)
        assert r.status_code == 200, r.text
        assert abs(r.json()["print_top_max"] - 73.0) < 0.01

    @pytest.mark.asyncio
    async def test_archive_with_other_layer_count_ignored(self, async_client: AsyncClient, printer_factory, db_session):
        from backend.app.models.archive import PrintArchive

        p = await printer_factory(name="P1")
        db_session.add(
            PrintArchive(
                printer_id=p.id, filename="a.3mf", file_path="a.3mf", file_size=1, total_layers=50, layer_height=0.04
            )
        )
        await db_session.commit()
        c = _client(layers=1800)
        r = await _post(async_client, p.id, "z=100", c)
        assert r.status_code == 409
        c.send_gcode.assert_not_called()


class TestPlateCheckHeightExact:
    @pytest.mark.asyncio
    async def test_exact_print_top_from_archive_file(self, async_client: AsyncClient, printer_factory, db_session):
        from backend.app.models.archive import PrintArchive

        p = await printer_factory(name="P1")
        db_session.add(
            PrintArchive(printer_id=p.id, filename="a.3mf", file_path="a.3mf", file_size=1, total_layers=781)
        )
        await db_session.commit()
        c = _client(layers=780)  # one off: still this print
        with (
            patch("backend.app.utils.threemf_tools.extract_max_z_height_from_3mf", return_value=93.6),
            patch("backend.app.utils.threemf_tools.extract_end_z_from_3mf", return_value=193.6),
        ):
            r = await _post(async_client, p.id, "z=250", c)
        assert r.status_code == 200, r.text
        assert abs(r.json()["print_top_max"] - 94.1) < 0.01

    @pytest.mark.asyncio
    async def test_moving_down_from_end_position_always_allowed(
        self, async_client: AsyncClient, printer_factory, db_session
    ):
        from backend.app.models.archive import PrintArchive

        p = await printer_factory(name="P1")
        db_session.add(
            PrintArchive(printer_id=p.id, filename="a.3mf", file_path="a.3mf", file_size=1, total_layers=780)
        )
        await db_session.commit()
        c = _client(layers=780)
        with (
            patch("backend.app.utils.threemf_tools.extract_max_z_height_from_3mf", return_value=245.0),
            patch("backend.app.utils.threemf_tools.extract_end_z_from_3mf", return_value=247.0),
        ):
            r = await _post(async_client, p.id, "z=250", c)
            assert r.status_code == 200, r.text
            r = await _post(async_client, p.id, "z=100", c)
            assert r.status_code == 409


class TestPlateCheckHeightCancelled:
    @pytest.mark.asyncio
    async def test_cancelled_print_counts_only_layers_reached(self, async_client: AsyncClient, printer_factory):
        p = await printer_factory(name="P1")
        c = _client(state="FAILED", layers=303, reached=40)  # planned 98 mm, stopped at 40 layers: 13.8 mm
        r = await _post(async_client, p.id, "z=100", c)
        assert r.status_code == 200, r.text

    @pytest.mark.asyncio
    async def test_cancelled_print_never_uses_end_position(
        self, async_client: AsyncClient, printer_factory, db_session
    ):
        from backend.app.models.archive import PrintArchive

        p = await printer_factory(name="P1")
        db_session.add(
            PrintArchive(printer_id=p.id, filename="a.3mf", file_path="a.3mf", file_size=1, total_layers=780)
        )
        await db_session.commit()
        c = _client(state="FAILED", layers=780, reached=779)
        with (
            patch("backend.app.utils.threemf_tools.extract_max_z_height_from_3mf", return_value=245.0),
            patch("backend.app.utils.threemf_tools.extract_end_z_from_3mf", return_value=247.0),
        ):
            r = await _post(async_client, p.id, "z=250", c)
        assert r.status_code == 409
