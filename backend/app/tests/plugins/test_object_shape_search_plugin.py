"""Object / Shape Search plugin pack + Host SDK 1.6 contract."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.plugins.host_sdk_contract import (
    HOST_SDK_METHODS,
    PLUGIN_HOST_SDK_VERSION,
    assert_method_allowed,
)
from app.plugins.permissions import validate_permissions

REPO = Path(__file__).resolve().parents[4]
PLUGIN_ID = "object_shape_search"


def test_host_sdk_16_shape_search_methods():
    assert PLUGIN_HOST_SDK_VERSION == "1.6.0"
    assert HOST_SDK_METHODS["host.requestAoiDraw"] == "host.sdk.request_aoi"
    assert HOST_SDK_METHODS["host.getAoiGeometry"] == "host.sdk.read_aoi"
    assert HOST_SDK_METHODS["host.importVector"] == "host.sdk.import_vector"
    assert HOST_SDK_METHODS["host.runShapeSearch"] == "host.sdk.run_shape_search"
    perms = [
        "host.sdk.request_aoi",
        "host.sdk.read_aoi",
        "host.sdk.import_vector",
        "host.sdk.run_shape_search",
    ]
    assert_method_allowed("host.requestAoiDraw", perms)
    assert_method_allowed("host.runShapeSearch", perms)
    with pytest.raises(Exception):
        assert_method_allowed("host.runShapeSearch", ["host.sdk.read_scene"])


@pytest.mark.parametrize("version", ["1.0.0", "1.1.0", "1.1.1"])
def test_object_shape_search_artifact_layout(version: str):
    art = REPO / "tools" / "plugins" / PLUGIN_ID / "artifacts" / version
    if not art.is_dir():
        pytest.skip("artifact missing")
    pack = json.loads((art / "pack.json").read_text(encoding="utf-8"))
    meta = json.loads((art / "ui" / "tool-meta.json").read_text(encoding="utf-8"))
    sig = json.loads((art / "SIGNATURE.json").read_text(encoding="utf-8"))
    panel = (art / "ui" / "panel.html").read_text(encoding="utf-8")
    assert pack["plugin_id"] == PLUGIN_ID
    assert pack["version"] == version
    assert pack["host_sdk"].startswith(">=1.6.0")
    assert pack["map_presentation"] == "vector_geojson"
    assert pack["optical_only"] is False
    assert meta["map_presentation"] == "vector_geojson"
    assert sig["publisher_id"] == "sateye-optical-indices"
    assert sig["digest"] == pack["digest"]
    perms = validate_permissions(meta["permissions"])
    assert "host.sdk.run_shape_search" in perms
    assert "host.sdk.import_vector" in perms
    assert "host.sdk.request_aoi" in perms
    assert (
        "Select AOI" in panel
        or "aoi-rect" in panel
        or "aoi-choice" in panel
        or "Choose how to add an area" in panel
    )
    assert "Upload KML" in panel or 'id="file"' in panel
    if version in ("1.1.0", "1.1.1"):
        assert "Apply / Execute" in panel
    if version == "1.1.1":
        assert "Choose how to add an area" in panel
        assert "Apply is inactive" in panel
    zpath = (
        REPO
        / "tools"
        / "plugins"
        / PLUGIN_ID
        / "releases"
        / f"{PLUGIN_ID}-{version}.zip"
    )
    assert zpath.is_file()
