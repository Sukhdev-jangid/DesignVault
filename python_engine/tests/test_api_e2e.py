from __future__ import annotations

import time
import io
import zipfile
from pathlib import Path

import cv2
import ezdxf
from fastapi.testclient import TestClient

from app.config import EngineConfig
from main import create_app
from tests.conftest import generate_synthetic_catalog_pdf


def test_full_api_workflow_import_search_manual_crop_and_backup(tmp_path: Path) -> None:
    data_dir = tmp_path / "DesignVaultData"
    token = "test-secret-token-123"
    cfg = EngineConfig(data_dir=str(data_dir), api_token=token)
    app = create_app(cfg)

    pdf_path, _ = generate_synthetic_catalog_pdf(
        tmp_path / "floral_jali_vol1.pdf", pages=2, designs_per_page=12
    )

    with TestClient(app) as client:
        headers = {"X-DesignVault-Token": token}

        # 1. Auth guard check
        assert client.get("/api/dashboard").status_code == 401
        assert client.get("/api/health", headers=headers).status_code == 200

        # 2. Import PDF
        imp_res = client.post(
            "/api/pdfs/import",
            json={"file_paths": [str(pdf_path)]},
            headers=headers,
        )
        assert imp_res.status_code == 200
        imp_data = imp_res.json()
        assert len(imp_data["imported"]) == 1
        pdf_id = imp_data["imported"][0]["id"]

        # 3. Poll queue until processing finishes
        deadline = time.time() + 20.0
        while time.time() < deadline:
            qs = client.get("/api/queue/status", headers=headers).json()
            if not qs["is_running"]:
                break
            time.sleep(0.1)

        # 4. Verify dashboard & PDF details
        dash = client.get("/api/dashboard", headers=headers).json()
        assert dash["total_pdfs"] == 1
        assert dash["total_pages"] == 2
        assert dash["total_designs"] >= 22

        details = client.get(f"/api/pdfs/{pdf_id}", headers=headers).json()
        assert details["pdf"]["processing_status"] == "indexed"
        assert len(details["pages"]) == 2
        page1_id = details["pages"][0]["id"]

        # PDF stream works for PDF.js
        pdf_stream = client.get(f"/api/pdfs/{pdf_id}/file", headers=headers)
        assert pdf_stream.status_code == 200
        assert pdf_stream.content.startswith(b"%PDF")

        # 5. Pick an extracted design crop, perturb as JPEG, and run visual image search
        designs_res = client.get(f"/api/designs?pdf_id={pdf_id}", headers=headers).json()
        target_design = designs_res["items"][3]
        crop_bgr = cv2.imread(target_design["crop_image_path"], cv2.IMREAD_COLOR)
        assert crop_bgr is not None
        ok, jpg_bytes = cv2.imencode(".jpg", crop_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 75])
        assert ok

        search_res = client.post(
            "/api/search/upload",
            files={"file": ("camera_query.jpg", jpg_bytes.tobytes(), "image/jpeg")},
            data={"threshold": "90", "search_mode": "both", "related_threshold": "55"},
            headers=headers,
        )
        assert search_res.status_code == 200
        sdata = search_res.json()
        assert sdata["search_mode"] == "both"
        assert sdata["query_style_summary"] is not None
        assert sdata["results_count"] >= 1
        assert sdata["related_count"] >= 1
        top_hit = sdata["results"][0]
        assert top_hit["design"]["id"] == target_design["id"]
        assert top_hit["design"]["pdf_filename"] == "floral_jali_vol1.pdf"
        assert top_hit["design"]["page_number"] == target_design["page_number"]
        assert 90.0 <= top_hit["similarity_score"] <= 100.0
        # Exact match must not duplicate inside related_results
        exact_ids = {r["design"]["id"] for r in sdata["results"]}
        related_ids = {r["design"]["id"] for r in sdata["related_results"]}
        assert exact_ids.isdisjoint(related_ids)
        assert "orb_score" in top_hit["algorithm_details"]

        # 6. Favorite toggle & history check
        fav_add = client.post(f"/api/favorites/{target_design['id']}", headers=headers)
        assert fav_add.status_code == 200 and fav_add.json()["is_favorite"] is True
        favs = client.get("/api/favorites", headers=headers).json()
        assert len(favs) == 1
        hist = client.get("/api/history", headers=headers).json()
        assert len(hist) == 1

        # 7. Manual region creation and edit
        manual_res = client.post(
            f"/api/pages/{page1_id}/designs",
            json={"bounding_box": {"x": 80, "y": 120, "w": 240, "h": 240}},
            headers=headers,
        )
        assert manual_res.status_code == 200
        manual_id = manual_res.json()["id"]
        assert manual_res.json()["is_manual"] is True

        patch_res = client.patch(
            f"/api/designs/{manual_id}",
            json={"bounding_box": {"x": 85, "y": 125, "w": 250, "h": 250}},
            headers=headers,
        )
        assert patch_res.status_code == 200
        assert patch_res.json()["bounding_box"]["w"] == 250

        # 8. Security: block path traversal on /api/files/view
        outside = tmp_path / "secret.txt"
        outside.write_text("secret")
        assert (
            client.get("/api/files/view", params={"path": str(outside)}, headers=headers).status_code
            == 403
        )
        assert (
            client.get(
                "/api/files/view",
                params={"path": target_design["thumbnail_path"]},
                headers=headers,
            ).status_code
            == 200
        )

        # 8b. Export selected matching + related designs for client (.pdf presentation sheet & .zip)
        selected_ids = [designs_res["items"][0]["id"], designs_res["items"][1]["id"], designs_res["items"][2]["id"]]
        client_pdf = tmp_path / "client_options.pdf"
        exp_pdf = client.post(
            "/api/designs/export-sheet",
            json={"design_ids": selected_ids, "destination_path": str(client_pdf)},
            headers=headers,
        )
        assert exp_pdf.status_code == 200
        assert exp_pdf.json()["format"] == "pdf"
        assert client_pdf.exists() and client_pdf.read_bytes().startswith(b"%PDF")

        client_zip = tmp_path / "client_options.zip"
        exp_zip = client.post(
            "/api/designs/export-sheet",
            json={"design_ids": selected_ids, "destination_path": str(client_zip)},
            headers=headers,
        )
        assert exp_zip.status_code == 200
        assert exp_zip.json()["format"] == "zip"
        assert client_zip.exists() and client_zip.stat().st_size > 1000

        # 8c. DXF Export (single matched design, bulk dxf_zip, and raw PNG upload converter)
        dxf_prev = client.post(
            f"/api/dxf/preview-design/{target_design['id']}",
            json={"units": "mm", "target_width": 1220.0},
            headers=headers,
        )
        assert dxf_prev.status_code == 200
        dprev_json = dxf_prev.json()
        assert dprev_json["path_count"] >= 1
        assert dprev_json["preview_png_data_url"].startswith("data:image/png;base64,")

        exported_dxf = tmp_path / "matched_design.dxf"
        dxf_exp = client.post(
            f"/api/dxf/export-design/{target_design['id']}",
            json={
                "destination_path": str(exported_dxf),
                "units": "mm",
                "target_width": 1220.0,
            },
            headers=headers,
        )
        assert dxf_exp.status_code == 200
        assert exported_dxf.exists()
        parsed_dxf = ezdxf.readfile(str(exported_dxf))
        assert len(list(parsed_dxf.modelspace().query("LWPOLYLINE"))) >= 1

        dxf_zip = tmp_path / "cnc_batch_dxf.zip"
        exp_dxf_zip = client.post(
            "/api/designs/export-sheet",
            json={
                "design_ids": selected_ids,
                "destination_path": str(dxf_zip),
                "export_format": "dxf_zip",
                "units": "mm",
                "target_width": 1220.0,
            },
            headers=headers,
        )
        assert exp_dxf_zip.status_code == 200
        assert exp_dxf_zip.json()["format"] == "dxf_zip"
        with zipfile.ZipFile(dxf_zip, "r") as zf:
            names = zf.namelist()
            assert len(names) == len(selected_ids)
            assert all(n.endswith(".dxf") for n in names)

        # Standalone PNG -> DXF preview & download endpoints
        img_bytes = Path(target_design["crop_image_path"]).read_bytes()
        up_prev = client.post(
            "/api/dxf/preview-upload",
            files={"file": ("query.png", img_bytes, "image/png")},
            data={"units": "mm", "target_width": "600", "smoothness": "0.3"},
            headers=headers,
        )
        assert up_prev.status_code == 200
        assert up_prev.json()["path_count"] >= 1

        up_dl = client.post(
            "/api/dxf/export-upload",
            files={"file": ("query.png", img_bytes, "image/png")},
            data={"units": "mm", "target_width": "600"},
            headers=headers,
        )
        assert up_dl.status_code == 200
        assert "application/dxf" in up_dl.headers.get("content-type", "")
        parsed_stream_dxf = ezdxf.read(io.StringIO(up_dl.content.decode("utf-8")))
        assert len(list(parsed_stream_dxf.modelspace().query("LWPOLYLINE"))) >= 1

        # 9. Backup archive & restore verification
        backup_zip = tmp_path / "vault_backup.zip"
        b_res = client.post(
            "/api/backup/create",
            json={"destination_path": str(backup_zip)},
            headers=headers,
        )
        assert b_res.status_code == 200
        assert backup_zip.exists() and backup_zip.stat().st_size > 1000

        # Delete PDF, verify empty, then restore backup
        assert client.delete(f"/api/pdfs/{pdf_id}", headers=headers).status_code == 200
        assert client.get("/api/dashboard", headers=headers).json()["total_pdfs"] == 0

        r_res = client.post(
            "/api/backup/restore",
            json={"source_path": str(backup_zip)},
            headers=headers,
        )
        assert r_res.status_code == 200
        assert r_res.json()["restored"] is True
        restored_dash = client.get("/api/dashboard", headers=headers).json()
        assert restored_dash["total_pdfs"] == 1
        assert restored_dash["total_favorites"] == 1
