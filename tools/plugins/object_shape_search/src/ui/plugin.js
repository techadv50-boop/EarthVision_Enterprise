(function () {
  "use strict";
  var boot = window.__EV_PLUGIN_BOOT__ || {};
  var parentOrigin = boot.parentOrigin || "*";
  var pending = {};
  var seq = 0;
  var sceneState = null;
  var aoiReady = false;
  var templateGeojson = null;
  var templateName = null;
  var lastLayerId = "shape-search-result";

  function el(id) { return document.getElementById(id); }
  function callHost(method, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var id = "op" + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      window.parent.postMessage(
        {
          v: 1,
          type: "request",
          id: id,
          plugin_id: boot.pluginId,
          version: boot.version,
          digest: boot.digest,
          method: method,
          params: params || {}
        },
        parentOrigin === "*" ? "*" : parentOrigin
      );
      setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(new Error("timeout " + method));
        }
      }, timeoutMs || 20000);
    });
  }
  window.addEventListener("message", function (ev) {
    var d = ev.data;
    if (!d || d.v !== 1 || !d.id || !pending[d.id]) return;
    var p = pending[d.id];
    delete pending[d.id];
    if (d.ok === false || d.type === "error") p.reject(new Error(d.error || "error"));
    else p.resolve(d.result);
  });

  function showErr(m) {
    var n = el("err");
    n.hidden = false;
    n.textContent = m;
  }
  function clearErr() {
    el("err").hidden = true;
    el("err").textContent = "";
  }
  function confValue() {
    return Number(el("conf").value || 35) / 100;
  }
  function setBusy(busy) {
    var hasScene = !!(sceneState && sceneState.scene_id);
    el("search").disabled = busy || !hasScene || !aoiReady;
    el("aoi-choice").disabled = busy || !hasScene;
    el("clear").disabled = busy;
    el("clear-template").disabled = busy || !templateGeojson;
    el("file").disabled = busy || !hasScene || !aoiReady;
    el("filelabel").className = "filebtn" + (busy || !hasScene || !aoiReady ? " disabled" : "");
    el("apply-hint").hidden = aoiReady;
    el("aoi-hint").hidden = aoiReady;
  }
  function setAoiUi(ready, bbox) {
    aoiReady = !!ready;
    var node = el("aoi-state");
    if (aoiReady) {
      node.className = "field ready";
      if (bbox && bbox.length === 4) {
        node.innerHTML =
          "<strong>Area ready</strong> · bbox " +
          bbox.map(function (x) { return Number(x).toFixed(4); }).join(", ");
      } else {
        node.innerHTML = "<strong>Area ready</strong> — Apply is active";
      }
    } else {
      node.className = "field";
      node.innerHTML = "<strong>Area:</strong> not set — Apply is inactive";
    }
  }
  function applyScene(scene) {
    sceneState = scene || null;
    var gate = el("gate");
    if (!scene || !scene.scene_id) {
      gate.className = "status warn";
      gate.textContent = "Inactive — turn Eye On for any scene on the map.";
      setBusy(false);
      el("search").disabled = true;
      return;
    }
    gate.className = "status ok";
    gate.textContent =
      "Active · " +
      (scene.family || scene.collection || "scene") +
      " · " +
      String(scene.scene_id).slice(0, 28) +
      (scene.optical_ok ? "" : " · non-optical (best effort)");
    setBusy(false);
  }
  function refreshScene() {
    return callHost("host.getSceneContext", {})
      .then(function (res) {
        applyScene(res && res.scene);
        return refreshAoi();
      })
      .then(function () {
        return callHost("host.resize", { height: Math.max(480, document.body.scrollHeight + 12) });
      })
      .catch(function (e) {
        showErr(e && e.message ? e.message : String(e));
      });
  }
  function refreshAoi() {
    return callHost("host.getAoiGeometry", {}).then(function (res) {
      setAoiUi(!!(res && res.ok && res.geometry), res && res.bbox);
      setBusy(false);
    }).catch(function () {
      setAoiUi(false, null);
      setBusy(false);
    });
  }
  function fileToBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var s = String(reader.result || "");
        var i = s.indexOf(",");
        resolve(i >= 0 ? s.slice(i + 1) : s);
      };
      reader.onerror = function () { reject(new Error("failed to read file")); };
      reader.readAsDataURL(file);
    });
  }

  el("meta").textContent =
    "slot · " + (boot.slot || "?") + " · v" + (boot.version || "") + " · sdk " + (boot.hostSdkVersion || "");
  window.parent.postMessage(
    { v: 1, type: "ready", plugin_id: boot.pluginId, version: boot.version, digest: boot.digest },
    parentOrigin === "*" ? "*" : parentOrigin
  );
  refreshScene();
  setInterval(refreshScene, 2500);
  callHost("host.resize", { height: 520 }).catch(function () {});

  el("conf").addEventListener("input", function () {
    el("conf-val").textContent = confValue().toFixed(2);
  });

  el("aoi-choice").addEventListener("change", function () {
    clearErr();
    var mode = el("aoi-choice").value;
    if (mode !== "rect" && mode !== "poly") return;
    callHost("host.requestAoiDraw", { mode: mode })
      .then(function (res) {
        el("out").textContent =
          (res && res.message) ||
          (mode === "rect" ? "Draw a rectangle on the map…" : "Draw a polygon on the map…");
        return callHost("host.resize", { height: Math.max(480, document.body.scrollHeight + 12) });
      })
      .catch(function (e) { showErr(e && e.message ? e.message : String(e)); });
  });

  el("file").addEventListener("change", function () {
    clearErr();
    if (!aoiReady) {
      showErr("Draw an area first, then upload a KML/KMZ template.");
      el("file").value = "";
      return;
    }
    var f = el("file").files && el("file").files[0];
    if (!f) return;
    setBusy(true);
    el("out").textContent = "Importing " + f.name + "…";
    fileToBase64(f)
      .then(function (b64) {
        var ext = (f.name.split(".").pop() || "kml").toLowerCase();
        return callHost(
          "host.importVector",
          { filename: f.name, content_base64: b64, format: ext },
          60000
        );
      })
      .then(function (res) {
        templateGeojson = res && res.geojson ? res.geojson : null;
        templateName = f.name;
        var n = (res && res.feature_count) || 0;
        el("template-state").innerHTML =
          "<strong>Template:</strong> " + f.name + " · " + n + " feature(s) — shape match mode";
        el("out").textContent = (res && res.message) || "Template ready";
        setBusy(false);
        return callHost("host.resize", { height: Math.max(480, document.body.scrollHeight + 12) });
      })
      .catch(function (e) {
        templateGeojson = null;
        templateName = null;
        el("template-state").innerHTML =
          "<strong>Template:</strong> none — will search all non-water objects";
        showErr(e && e.message ? e.message : String(e));
        setBusy(false);
      });
  });

  el("clear-template").addEventListener("click", function () {
    templateGeojson = null;
    templateName = null;
    el("file").value = "";
    el("template-state").innerHTML =
      "<strong>Template:</strong> none — will search all non-water objects";
    el("out").textContent = "Template cleared";
    setBusy(false);
  });

  el("search").addEventListener("click", function () {
    clearErr();
    if (!aoiReady) {
      showErr("Draw an area first. Apply stays inactive until an AOI exists.");
      return;
    }
    setBusy(true);
    el("out").textContent = "Applying / executing…";
    refreshAoi()
      .then(function () {
        if (!aoiReady) {
          throw new Error("Draw an AOI over the cloud-free area first.");
        }
        var params = {
          confidence_min: confValue(),
          max_results: 40
        };
        if (templateGeojson) {
          params.template_geojson = templateGeojson;
          params.template_filename = templateName || "template.kml";
        }
        return callHost("host.runShapeSearch", params, 120000);
      })
      .then(function (res) {
        lastLayerId = (res && res.layer_id) || lastLayerId;
        el("out").textContent =
          (res && res.message ? res.message : "Applied") +
          (res && res.formula ? "\n" + res.formula : "") +
          (res && typeof res.count === "number" ? "\nMatches: " + res.count : "");
        return callHost("host.setAnalysisResult", {
          result: {
            title: "Object / Shape Search",
            summary: (res && res.message) || "Apply complete",
            metrics: [
              { label: "Mode", value: (res && res.mode) || "—" },
              { label: "Matches", value: (res && res.count) != null ? res.count : "—" },
              { label: "Scene", value: (sceneState && sceneState.family) || "—" },
              { label: "Template", value: templateName || "(none — non-water objects)" }
            ]
          }
        });
      })
      .then(function () {
        return callHost("host.resize", { height: Math.max(480, document.body.scrollHeight + 12) });
      })
      .catch(function (e) {
        showErr(e && e.message ? e.message : String(e));
        el("out").textContent = "Result: —";
      })
      .then(function () { setBusy(false); });
  });

  el("clear").addEventListener("click", function () {
    clearErr();
    callHost("host.clearMapLayer", {
      layer_id: lastLayerId,
      label_includes: "Shape matches",
      restore_scenes: true
    })
      .then(function () {
        return callHost("host.clearMapLayer", {
          label_includes: "Objects except water",
          restore_scenes: true
        });
      })
      .then(function () {
        el("out").textContent = "Results cleared";
      })
      .catch(function (e) {
        showErr(e && e.message ? e.message : String(e));
      });
  });
})();
