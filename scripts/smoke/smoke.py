#!/usr/bin/env python3
"""Janus headless iOS-simulator smoke test.

Drives a booted simulator with AXe (taps/swipes/typing + `axe describe-ui`
accessibility tree) and `xcrun simctl` (install/launch/screenshot/appearance).
Flows are declared as data in scripts/smoke/flows.json. Python 3 stdlib only;
image diffs use ImageMagick (`magick`) when it is installed.

Usage (from the repo root):
  python3 scripts/smoke/smoke.py                       # run every flow, light + dark
  python3 scripts/smoke/smoke.py --flows feed,drawer   # a subset
  python3 scripts/smoke/smoke.py --update-baseline     # (re)record screenshot baselines
  python3 scripts/smoke/smoke.py ls [regex]            # explore: list on-screen a11y elements
  python3 scripts/smoke/smoke.py tap <regex>           # explore: tap an element by label/id
  python3 scripts/smoke/smoke.py shot <path.png>       # explore: screenshot
  python3 scripts/smoke/smoke.py audit ['{"heading":true}']  # explore: VoiceOver lint of the current screen
  python3 scripts/smoke/smoke.py --no-a11y | --strict-a11y   # skip / harden the per-shot a11y audit

See docs/SMOKE.md for the step DSL and known limitations.
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
DEFAULT_UDID = "B017F158-BFFD-40D4-9EB8-6E21DCBB01B8"  # iPhone 17 (smoke-test sim)
DEFAULT_APP = REPO / "ios/build_sim/Build/Products/Release-iphonesimulator/Janus.app"
BUNDLE_ID = "com.janus.client"
BASELINE_ROOT = Path(os.environ.get("JANUS_SMOKE_BASELINES", Path.home() / ".janus-smoke/baselines"))
SCALE = 3  # px per point on iPhone 17 / 17 Pro (1206x2622 px = 402x874 pt)


# ----------------------------------------------------------------------------- shell helpers


def run(cmd: list[str], timeout: float = 60, check: bool = True) -> subprocess.CompletedProcess:
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise StepError(f"{' '.join(cmd[:4])}... timed out after {timeout:.0f}s (host overloaded?)") from None
    if check and p.returncode != 0:
        raise StepError(f"{' '.join(cmd[:3])}... exited {p.returncode}: {(p.stderr or p.stdout).strip()[:300]}")
    return p


class StepError(Exception):
    pass


# ----------------------------------------------------------------------------- simulator


class Sim:
    def __init__(self, udid: str):
        self.udid = udid
        self.width = 402.0
        self.height = 874.0
        self._snap: list[dict] | None = None
        self.raw: list[dict] = []  # last describe-ui tree, as returned

    # --- lifecycle
    def device_name(self) -> str:
        out = run(["xcrun", "simctl", "list", "devices", "-j"]).stdout
        for devs in json.loads(out)["devices"].values():
            for d in devs:
                if d["udid"] == self.udid:
                    return d["name"]
        raise StepError(f"simulator {self.udid} not found")

    def boot(self) -> None:
        run(["xcrun", "simctl", "boot", self.udid], check=False)  # "already booted" is fine
        run(["xcrun", "simctl", "bootstatus", self.udid, "-b"], timeout=300)

    def reinstall(self, app: Path, erase: bool = False) -> None:
        if erase:
            run(["xcrun", "simctl", "shutdown", self.udid], check=False)
            run(["xcrun", "simctl", "erase", self.udid], timeout=120)
            self.boot()
        else:
            run(["xcrun", "simctl", "terminate", self.udid, BUNDLE_ID], check=False, timeout=180)
            run(["xcrun", "simctl", "uninstall", self.udid, BUNDLE_ID], check=False, timeout=180)
            # The Keychain survives an uninstall. Janus treats stored accounts / the legacy Keychain
            # settings key as "existing install" evidence and then skips first-run onboarding, so wipe
            # the simulator's Keychain to make this a genuinely fresh install.
            run(["xcrun", "simctl", "keychain", self.udid, "reset"], check=False, timeout=120)
        run(["xcrun", "simctl", "install", self.udid, str(app)], timeout=300)

    def launch(self) -> None:
        # Generous timeouts: under heavy host load CoreSimulator can take >60s to answer.
        run(["xcrun", "simctl", "terminate", self.udid, BUNDLE_ID], check=False, timeout=180)
        time.sleep(0.5)
        run(["xcrun", "simctl", "launch", self.udid, BUNDLE_ID], timeout=180)

    def appearance(self, mode: str) -> None:
        run(["xcrun", "simctl", "ui", self.udid, "appearance", mode])

    def status_bar_override(self) -> None:
        # Freeze the clock/battery/signal so status-bar pixels are stable across runs.
        run(["xcrun", "simctl", "status_bar", self.udid, "override", "--time", "9:41",
             "--batteryState", "charged", "--batteryLevel", "100", "--wifiBars", "3",
             "--cellularMode", "notSupported"], check=False)

    def screenshot(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        run(["xcrun", "simctl", "io", self.udid, "screenshot", str(path)])

    # --- accessibility tree
    def snapshot(self) -> list[dict]:
        last = ""
        for attempt in range(4):
            if attempt:
                time.sleep(0.5 * 2 ** attempt)  # 1s, 2s, 4s backoff
            try:
                p = run(["axe", "describe-ui", "--udid", self.udid], check=False, timeout=60)
            except StepError:
                last = "describe-ui timed out"
                continue
            try:
                roots = json.loads(p.stdout)
            except json.JSONDecodeError:
                last = (p.stderr or p.stdout)[:200]
                continue
            els: list[dict] = []

            def walk(n: dict, depth: int, nested: bool) -> None:
                f = n.get("frame") or {}
                typ = n.get("type") or ""
                if typ == "Application" and f:
                    self.width, self.height = f.get("width", self.width), f.get("height", self.height)
                if f:
                    cx, cy = f["x"] + f["width"] / 2, f["y"] + f["height"] / 2
                    els.append({
                        "label": n.get("AXLabel") or n.get("title") or "",
                        "id": n.get("AXUniqueId") or "",
                        "value": n.get("AXValue") or "",
                        "type": typ,
                        "role": n.get("role") or "",
                        "help": n.get("help") or "",
                        "enabled": n.get("enabled", True) is not False,
                        "actions": [a if isinstance(a, str) else (a.get("name") or a.get("label") or "")
                                    for a in (n.get("custom_actions") or [])],
                        "traits": list(n.get("traits") or []),
                        "frame": f,
                        "cx": cx, "cy": cy,
                        "onscreen": f["width"] > 0 and f["height"] > 0
                        and 0 <= cx <= self.width and 0 <= cy <= self.height,
                        "depth": depth,
                        # Inside another VoiceOver element (e.g. the Text in a Button): AXe lists
                        # it, VoiceOver never visits it on its own.
                        "nested": nested,
                    })
                inner = nested or typ in A11Y_ELEMENT_TYPES
                for c in n.get("children") or []:
                    walk(c, depth + 1, inner)

            for r in roots:
                walk(r, 0, False)
            self._snap = els
            self.raw = roots
            return els
        raise StepError(f"axe describe-ui returned no JSON: {last}")

    def find(self, sel: dict, onscreen: bool = True, els: list[dict] | None = None) -> list[dict]:
        """sel keys: label / id / value / any (regex, re.search), type (exact), index."""
        els = els if els is not None else self.snapshot()
        out = []
        for e in els:
            if onscreen and not e["onscreen"]:
                continue
            if sel.get("type") and e["type"] != sel["type"]:
                continue
            if "below" in sel and e["frame"]["y"] < sel["below"]:  # frame top must be at/under y (pt)
                continue
            if "above" in sel and e["frame"]["y"] > sel["above"]:  # frame top must be at/over y (pt)
                continue
            ok = True
            for k in ("label", "id", "value"):
                if k in sel and not re.search(sel[k], str(e[k])):
                    ok = False
            if "any" in sel and not any(re.search(sel["any"], str(e[k])) for k in ("label", "id", "value")):
                ok = False
            if ok:
                out.append(e)
        return out

    # --- input
    def tap_xy(self, x: float, y: float) -> None:
        run(["axe", "tap", "-x", f"{x:.0f}", "-y", f"{y:.0f}", "--udid", self.udid])

    def swipe(self, x1, y1, x2, y2, duration: float = 0.3, delta: float | None = None) -> None:
        # A small --delta (many intermediate touch points) is what RNGH pan gestures need to
        # recognise an edge swipe; AXe's default step is too coarse for the 20pt drawer strip.
        cmd = ["axe", "swipe", "--start-x", f"{x1:.0f}", "--start-y", f"{y1:.0f}", "--end-x", f"{x2:.0f}",
               "--end-y", f"{y2:.0f}", "--duration", str(duration), "--udid", self.udid]
        if delta:
            cmd += ["--delta", str(delta)]
        run(cmd)

    def type_text(self, text: str) -> None:
        try:
            p = subprocess.run(["axe", "type", "--stdin", "--udid", self.udid], input=text, capture_output=True,
                               text=True, timeout=60)
        except subprocess.TimeoutExpired:
            raise StepError("axe type timed out (host overloaded?)") from None
        if p.returncode != 0:
            raise StepError(f"axe type failed: {p.stderr.strip()[:200]}")

    def gesture(self, preset: str, duration: float | None = None) -> None:
        cmd = ["axe", "gesture", preset, "--screen-width", f"{self.width:.0f}", "--screen-height",
               f"{self.height:.0f}", "--udid", self.udid]
        if duration:
            cmd += ["--duration", str(duration)]
        run(cmd)

    def button(self, name: str) -> None:
        run(["axe", "button", name, "--udid", self.udid])


# ----------------------------------------------------------------------------- image diff


def have_magick() -> bool:
    return shutil.which("magick") is not None


def image_diff(a: Path, b: Path, diff_out: Path, masks_pt: list[list[float]], fuzz: str = "12%") -> float:
    """Percent of differing pixels between two screenshots, after masking rects (points) and
    downscaling 3x (cheap + tolerant to anti-aliasing). Returns -1 if the sizes differ."""
    draws: list[str] = []
    for x, y, w, h in masks_pt:
        draws += ["-draw", f"rectangle {x * SCALE:.0f},{y * SCALE:.0f},{(x + w) * SCALE:.0f},{(y + h) * SCALE:.0f}"]

    def prep(src: Path, dst: Path) -> None:
        run(["magick", str(src), "-fill", "magenta", *draws, "-resize", "33.3333%", str(dst)])

    tmp_a, tmp_b = diff_out.with_suffix(".a.png"), diff_out.with_suffix(".b.png")
    prep(a, tmp_a)
    prep(b, tmp_b)
    ida = run(["magick", "identify", "-format", "%wx%h", str(tmp_a)]).stdout
    idb = run(["magick", "identify", "-format", "%wx%h", str(tmp_b)]).stdout
    if ida != idb:
        return -1.0
    p = run(["magick", "compare", "-metric", "AE", "-fuzz", fuzz, str(tmp_a), str(tmp_b), str(diff_out)],
            check=False)
    tmp_a.unlink(missing_ok=True)
    tmp_b.unlink(missing_ok=True)
    m = re.match(r"\s*([0-9.eE+]+)", p.stderr or "")
    if not m:
        raise StepError(f"magick compare: {p.stderr.strip()[:200]}")
    w, h = (int(v) for v in ida.split("x"))
    return 100.0 * float(m.group(1)) / (w * h)


# ----------------------------------------------------------------------------- accessibility audit

# AXe types that are one VoiceOver stop; anything below them is folded into their label.
A11Y_ELEMENT_TYPES = {"Button", "Link", "StaticText", "Heading", "Image", "TextField", "SearchField",
                      "SecureTextField", "TextView", "Switch", "Slider", "Cell", "CheckBox", "RadioButton",
                      "Tab", "GenericElement", "ProgressIndicator", "Incrementor", "PopUpButton"}
# Interactive types that must have a spoken name.
A11Y_NAMED_TYPES = {"Button", "Link", "Slider", "Switch", "TextField", "SearchField", "SecureTextField",
                    "Cell", "CheckBox", "RadioButton", "Tab", "Incrementor", "PopUpButton"}
A11Y_TARGET_TYPES = A11Y_NAMED_TYPES - {"Cell"}
# UIKit's own scroll indicators show up as Sliders; not ours.
A11Y_SYSTEM_LABEL = re.compile(r"^(Vertical|Horizontal) scroll bar")
A11Y_RULES = ("unlabeled", "icon-name-label", "action-name", "tap-wording", "abbrev-time", "target-size",
              "dup-adjacent", "heading", "actions")
_IONICON_NAMES: set[str] | None = None


def ionicon_names() -> set[str]:
    global _IONICON_NAMES
    if _IONICON_NAMES is None:
        p = REPO / "node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json"
        try:
            _IONICON_NAMES = set(json.loads(p.read_text()))
        except (OSError, json.JSONDecodeError):
            _IONICON_NAMES = set()
    return _IONICON_NAMES


def a11y_audit(els: list[dict], opts: dict | None = None) -> list[dict]:
    """VoiceOver lint over one `Sim.snapshot()`. Returns issues {rule, severity, type, label, id, detail}.

    Rules (severity): unlabeled (fail) · icon-name-label (fail) · action-name (fail: a custom action
    VoiceOver would read as a code identifier, e.g. "openCommunity") · tap-wording (warn) ·
    abbrev-time (warn: "5m", "1.2k" read as "5 meters", "1.2 k") · target-size (warn < 44pt,
    fail < 24pt; frames exclude hitSlop) · dup-adjacent (warn) · heading (fail, opt-in:
    opts.heading) · actions (fail, opt-in: opts.actions = [{select, require: [regex…]}]).
    Only on-screen, non-nested elements are checked."""
    opts = opts or {}
    out: list[dict] = []
    icons = ionicon_names()
    ident = re.compile(r"^[a-z]+(-[a-z0-9]+)+$")
    camel = re.compile(r"^[a-z][a-z0-9]*([A-Z][A-Za-z0-9]*)*(:\d+)?$")
    # "Double-tap to …" is how a non-button element (a pressable heading, a
    # spoiler) tells VoiceOver users it activates; "Tap to…" / "Long-press" is not.
    tap = re.compile(r"(?i)(?<!double-)(?<!double )\b(tap|click|long[- ]press)\b")
    abbrev = re.compile(r"(?<![\w.:/])(\d+[mhdwy]|\d+(\.\d)?k)(?![\w-])")
    vis = [e for e in els if e["onscreen"] and not e.get("nested") and e["type"] in A11Y_ELEMENT_TYPES
           and not A11Y_SYSTEM_LABEL.match(e["label"])]

    def issue(rule: str, sev: str, e: dict | None, detail: str) -> None:
        out.append({"rule": rule, "severity": sev, "type": e["type"] if e else "", "label": (e or {}).get("label", "")[:120],
                    "id": (e or {}).get("id", ""), "detail": detail})

    for e in vis:
        label = e["label"].strip()
        if e["type"] in A11Y_NAMED_TYPES and not label:
            issue("unlabeled", "fail", e, f"{e['type']} with no label (id={e['id'] or '-'})")
            continue
        if label and (label in icons or ident.match(label)):
            issue("icon-name-label", "fail", e, f"label {label!r} is an icon/identifier name")
        for a in e.get("actions") or []:
            if a and camel.match(a):
                issue("action-name", "fail", e, f"custom action spoken as {a!r}")
        for text in (label, e.get("help") or ""):
            m = tap.search(text)
            if m:
                issue("tap-wording", "warn", e, f"{m.group(0)!r} in {'label' if text is label else 'hint'}")
                break
        m = abbrev.search(label)
        if m:
            issue("abbrev-time", "warn", e, f"{m.group(0)!r} is spoken literally")
        if e["type"] in A11Y_TARGET_TYPES and e.get("enabled", True):
            f = e["frame"]
            w, h = f["width"], f["height"]
            if 0 < min(w, h) < 24:
                issue("target-size", "fail", e, f"{w:.0f}x{h:.0f}pt (< 24)")
            elif 0 < min(w, h) < 44:
                issue("target-size", "warn", e, f"{w:.0f}x{h:.0f}pt (< 44; hitSlop not visible to AXe)")
    for a, b in zip(vis, vis[1:]):
        if a["label"] and a["label"] == b["label"] and a["type"] == b["type"]:
            issue("dup-adjacent", "warn", b, f"same label as the previous element: {a['label'][:60]!r}")
    if opts.get("heading") and not any(e["type"] == "Heading" for e in vis):
        issue("heading", "fail", None, "no Heading on screen (VoiceOver rotor can't find the title)")
    for req in opts.get("actions") or []:
        sel = req.get("select") or {}
        hits = [e for e in vis if all(re.search(sel[k], str(e[k])) for k in ("label", "id", "type") if k in sel)]
        if not hits:
            issue("actions", "fail", None, f"no element matches {sel}")
            continue
        for e in hits:
            for need in req.get("require") or []:
                if not any(re.search(need, a) for a in e.get("actions") or []):
                    issue("actions", "fail", e, f"missing custom action /{need}/ (has {e.get('actions')})")
    return out


def a11y_allowed(issue: dict, flow: str, allow: list[dict]) -> str | None:
    """The `why` of the first allowlist entry matching this issue, else None."""
    import fnmatch
    for a in allow:
        if a.get("rule") not in (None, "*", issue["rule"]):
            continue
        if not fnmatch.fnmatch(flow, a.get("flow", "*")):
            continue
        if "label" in a and not re.search(a["label"], issue["label"]):
            continue
        if "id" in a and not re.search(a["id"], issue["id"]):
            continue
        if "detail" in a and not re.search(a["detail"], issue["detail"]):
            continue
        return a["why"]
    return None


def load_a11y_allow(path: Path) -> list[dict]:
    if not path.exists():
        return []
    entries = json.loads(path.read_text())
    entries = entries.get("allow", []) if isinstance(entries, dict) else entries
    for i, a in enumerate(entries):
        if not str(a.get("why", "")).strip():
            raise SystemExit(f"{path}: allowlist entry {i} has no 'why' — every exception needs a reason")
        if a.get("rule") not in (None, "*", *A11Y_RULES):
            raise SystemExit(f"{path}: allowlist entry {i} names unknown rule {a.get('rule')!r}")
    return entries


# ----------------------------------------------------------------------------- runner


class Runner:
    def __init__(self, args: argparse.Namespace, sim: Sim, spec: dict):
        self.a = args
        self.sim = sim
        self.spec = spec
        self.defaults = spec.get("defaults", {})
        self.out = Path(args.out)
        self.results: list[dict] = []
        self.device = sim.device_name()
        self.baseline_dir = BASELINE_ROOT / re.sub(r"[^A-Za-z0-9]+", "-", self.device).strip("-")
        self.appearance = "light"
        self.magick = have_magick()
        self.status_mask = spec.get("statusBarMask", [0, 0, 402, 62])
        # True right after a fresh install, until the first launch. Flows marked "fresh" (e.g.
        # onboarding) need it; they reinstall first when an earlier flow already launched the app.
        self.pristine = False
        # VoiceOver audit at every shot (light appearance only); see a11y_audit().
        self.a11y_on = not args.no_a11y and self.defaults.get("a11y", True) is not False
        self.a11y_allow = load_a11y_allow(Path(args.a11y_allow))

    # --- selectors
    @staticmethod
    def selector(step: dict, key: str) -> dict:
        v = step[key]
        if isinstance(v, dict):
            return v
        sel = {"any": v}
        for k in ("type", "index", "below", "above"):
            if k in step:
                sel[k] = step[k]
        return sel

    def wait_for(self, sel: dict, timeout: float, present: bool = True) -> dict | None:
        timeout *= self.a.timeout_scale
        deadline = time.monotonic() + timeout
        poll = float(self.defaults.get("poll", 0.5))
        while True:
            try:
                hits = self.sim.find(sel)
            except StepError as e:  # transient AXe failure ("No translation object…"): keep polling
                if time.monotonic() >= deadline:
                    raise StepError(f"waiting for {sel}: {e}") from None
                time.sleep(1)
                continue
            if present and hits:
                idx = sel.get("index", 0)
                return hits[idx] if idx < len(hits) else hits[-1]
            if not present and not hits:
                return None
            if time.monotonic() >= deadline:
                what = "visible" if present else "gone"
                raise StepError(f"timeout {timeout:.0f}s waiting for {sel} to be {what}")
            time.sleep(poll)

    # --- step execution
    def do_step(self, step: dict, flow: str, rec: dict) -> None:
        sim = self.sim
        tmo = float(step.get("timeout", self.defaults.get("timeout", 15)))
        settle = float(step.get("settle", self.defaults.get("settle", 0.6)))

        if "reinstall" in step:
            sim.reinstall(Path(self.a.app_copy))
            self.pristine = True
        elif "launch" in step:
            sim.launch()
            self.pristine = False
        elif "wait" in step:
            el = self.wait_for(self.selector(step, "wait"), tmo)
            rec["matched"] = el["label"][:80] or el["id"]
        elif "waitGone" in step or "assertNotVisible" in step:
            key = "waitGone" if "waitGone" in step else "assertNotVisible"
            # assertNotVisible checks immediately (with a small grace); waitGone polls up to timeout
            self.wait_for(self.selector(step, key), tmo if key == "waitGone" else float(step.get("timeout", 2)),
                          present=False)
        elif "assertVisible" in step:
            el = self.wait_for(self.selector(step, "assertVisible"), float(step.get("timeout", 3)))
            rec["matched"] = el["label"][:80] or el["id"]
        elif "tap" in step:
            sel = self.selector(step, "tap")
            try:
                el = self.wait_for(sel, tmo if "fallback" not in step else float(step.get("timeout", 3)))
                # Default: tap the element's center. "at": [fx, fy] picks a fractional point inside its
                # frame instead (e.g. [0.3, 0] = left third, top edge); "offset": [dx, dy] adds points.
                f = el["frame"]
                fx, fy = step.get("at", [0.5, 0.5])
                dx, dy = step.get("offset", [0, 0])
                sim.tap_xy(f["x"] + f["width"] * fx + dx, f["y"] + f["height"] * fy + dy)
                rec["matched"] = el["label"][:80] or el["id"]
            except StepError:
                if "fallback" in step:
                    x, y = step["fallback"]
                    sim.tap_xy(x, y)
                    rec["fallback"] = True
                    rec["note"] = f"a11y miss; coordinate tap ({x},{y})"
                elif step.get("optional"):
                    rec["note"] = "optional element absent; skipped"
                    return
                else:
                    raise
            time.sleep(settle)
        elif "tapXY" in step:
            x, y = step["tapXY"]
            sim.tap_xy(x, y)
            time.sleep(settle)
        elif "swipe" in step:
            x1, y1, x2, y2 = step["swipe"]
            sim.swipe(x1, y1, x2, y2, float(step.get("duration", 0.3)), step.get("delta"))
            time.sleep(settle)
        elif "scrollUntil" in step:
            # Swipe (default: content up) until the element's center is on screen and clear of the
            # bottom `margin` points, up to `maxSwipes`.
            sel = self.selector(step, "scrollUntil")
            margin = float(step.get("margin", 40))
            x1, y1, x2, y2 = step.get("by", [201, 640, 201, 340])
            for _ in range(int(step.get("maxSwipes", 6)) + 1):
                hits = [e for e in sim.find(sel) if e["cy"] < sim.height - margin]
                if hits:
                    rec["matched"] = hits[0]["label"][:80] or hits[0]["id"]
                    break
                sim.swipe(x1, y1, x2, y2, 0.4, 10)
                time.sleep(0.8)
            else:
                if not sim.find(sel):  # at the end of the list an on-screen hit inside the margin is fine
                    raise StepError(f"{sel} not reached after scrolling")
        elif "gesture" in step:
            sim.gesture(step["gesture"], step.get("duration"))
            time.sleep(settle)
        elif "input" in step:
            text = step["input"]
            if "clearWith" in step:  # e.g. a field's clear button, so a retry starts from empty
                hits = sim.find(self.selector(step, "clearWith"))
                if hits:
                    sim.tap_xy(hits[0]["cx"], hits[0]["cy"])
                    time.sleep(0.5)
            delay = float(step.get("charDelay", 0))
            if delay:
                # One keystroke at a time: controlled RN TextInputs that re-render on the first
                # keystroke can drop the rest of a burst typed by HID.
                for ch in text:
                    sim.type_text(ch)
                    time.sleep(delay)
            else:
                sim.type_text(text)
            time.sleep(settle)
            if "into" in step:
                hits = sim.find(self.selector(step, "into"))
                got = hits[0]["value"] if hits else None
                rec["matched"] = f"value={got!r}"
                if got != text:
                    raise StepError(f"typed {text!r} but field holds {got!r}")
        elif "button" in step:
            sim.button(step["button"])
            time.sleep(settle)
        elif "sleep" in step:
            time.sleep(float(step["sleep"]))
        elif "shot" in step:
            self.shot(step, flow, rec)
        else:
            raise StepError(f"unknown step: {step}")
        # Optional post-condition for an action: fail (and so retry, with "retries") unless the
        # expected element appears / disappears. Use it for gestures that a loaded host can drop.
        if "until" in step:
            self.wait_for(self.selector(step, "until"), float(step.get("untilTimeout", 8)))
        if "untilGone" in step:
            self.wait_for(self.selector(step, "untilGone"), float(step.get("untilTimeout", 8)), present=False)

    def shot(self, step: dict, flow: str, rec: dict) -> None:
        if "delay" in step:
            time.sleep(float(step["delay"]))
        name = f"{self.appearance}/{flow}/{step['shot']}.png"
        path = self.out / "shots" / name
        self.sim.screenshot(path)
        rec["screenshot"] = str(path)
        if not path.exists() or path.stat().st_size < 10_000:
            raise StepError("screenshot missing or empty")
        self.audit_a11y(step, flow, rec)
        base = self.baseline_dir / name
        rec["baseline"] = str(base)
        if self.a.update_baseline:
            base.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, base)
            rec["diff"] = "baseline updated"
            return
        if not base.exists():
            rec["diff"] = "no baseline"
            return
        if not self.magick:
            rec["diff"] = "skipped (ImageMagick not installed)"
            return
        masks = [self.status_mask] + list(step.get("mask", []))
        diff_png = self.out / "diffs" / name
        diff_png.parent.mkdir(parents=True, exist_ok=True)
        pct = image_diff(path, base, diff_png, masks)
        threshold = float(step.get("threshold", self.defaults.get("diffThreshold", 25)))
        rec["diffPct"] = round(pct, 2)
        rec["diffImage"] = str(diff_png)
        hard = bool(step.get("strictDiff", self.a.strict_diff))
        if pct < 0 or pct > threshold:
            msg = (f"image diff {pct:.1f}% > {threshold}% vs baseline" if pct >= 0
                   else "screenshot size differs from baseline")
            if hard:
                raise StepError(msg)
            rec["warning"] = msg

    def audit_a11y(self, step: dict, flow: str, rec: dict) -> None:
        """Lint the on-screen accessibility tree at this shot (light pass only). Unallowlisted
        failures mark the step's `a11y.status` "fail" (the flow then fails at its end, without
        aborting the remaining steps); warnings only fail under --strict-a11y."""
        opts = step.get("a11y", self.defaults.get("a11y", True))
        if not self.a11y_on or opts is False or self.appearance != "light":
            return
        opts = opts if isinstance(opts, dict) else {}
        try:
            els = self.sim.snapshot()
        except StepError as e:
            rec["a11y"] = {"status": "error", "error": str(e)}
            return
        raw = self.out / "a11y" / self.appearance / flow / f"{step['shot']}.json"
        raw.parent.mkdir(parents=True, exist_ok=True)
        raw.write_text(json.dumps(self.sim.raw, indent=1))
        issues = a11y_audit(els, opts)
        for i in issues:
            why = a11y_allowed(i, flow, self.a11y_allow)
            if why:
                i["allowed"] = why
        live = [i for i in issues if not i.get("allowed")]
        fails = [i for i in live if i["severity"] == "fail" or self.a.strict_a11y]
        warns = [i for i in live if i not in fails]
        rec["a11y"] = {"status": "fail" if fails else "pass", "fail": len(fails), "warn": len(warns),
                       "allowed": len(issues) - len(live), "tree": str(raw), "issues": issues}
        if fails:
            rec["note"] = (rec.get("note", "") + f" a11y: {len(fails)} fail").strip()

    def run_flow(self, flow: dict) -> dict:
        name = flow["name"]
        fr = {"flow": name, "appearance": self.appearance, "steps": [], "status": "pass"}
        t0 = time.monotonic()
        prefix: list[dict] = []
        if flow.get("fresh") and not self.pristine:
            # Needs a never-launched install (first-run onboarding): reinstall unless the
            # appearance pass's own fresh install hasn't been launched yet.
            if self.a.no_install:
                print("    skip  (flow needs a fresh install; --no-install given)", flush=True)
                fr["status"] = "skip"
                fr["ms"] = 0
                return fr
            prefix.append({"reinstall": True, "desc": "fresh install (uninstall + Keychain reset)"})
        if flow.get("relaunch", True):
            prefix.append({"launch": True, "desc": "relaunch app", "retries": 1})
            # "launchSteps": false — the flow handles what the app shows first (e.g. onboarding).
            if flow.get("launchSteps", True):
                prefix += list(self.spec.get("launchSteps", []))
        steps = prefix + list(flow["steps"])
        failed = False
        for i, step in enumerate(steps):
            desc = step.get("desc") or json.dumps({k: v for k, v in step.items() if k != "desc"})[:90]
            rec = {"i": i, "desc": desc, "status": "pass"}
            if failed:
                rec["status"] = "skip"
                fr["steps"].append(rec)
                continue
            s0 = time.monotonic()
            attempts = int(step.get("retries", 0)) + 1
            for attempt in range(attempts):
                try:
                    self.do_step(step, name, rec)
                    if attempt:
                        rec["attempts"] = attempt + 1
                        rec["note"] = f"passed on attempt {attempt + 1} (first error: {rec.pop('error')})"
                    break
                except StepError as e:
                    rec.setdefault("error", str(e))
                    if attempt + 1 < attempts:
                        time.sleep(1)
                    else:
                        rec["error"] = str(e)
            if "error" in rec:
                rec["status"] = "fail"
                failed = True
                fr["status"] = "fail"
                try:
                    p = self.out / "failures" / f"{self.appearance}-{name}-step{i}.png"
                    self.sim.screenshot(p)
                    rec["failureShot"] = str(p)
                    (p.with_suffix(".ax.txt")).write_text(
                        "\n".join(f"{e['type']:14} ({e['cx']:.0f},{e['cy']:.0f}) id={e['id']!r} {e['label'][:100]!r}"
                                  for e in self.sim.snapshot() if e["onscreen"] and (e["label"] or e["id"])))
                except Exception:  # noqa: BLE001 — best effort diagnostics
                    pass
            elif rec.get("warning"):
                pass
            rec["ms"] = int((time.monotonic() - s0) * 1000)
            mark = {"pass": "ok  ", "fail": "FAIL", "skip": "skip"}[rec["status"]]
            extra = rec.get("error") or rec.get("warning") or rec.get("note") or ""
            if "diffPct" in rec:
                extra = f"diff {rec['diffPct']}% {extra}"
            if rec.get("a11y", {}).get("status") in ("pass", "fail"):
                ax = rec["a11y"]
                extra = f"{extra} [a11y {ax['fail']} fail / {ax['warn']} warn]".strip()
            print(f"    {mark} {rec['ms']:6d}ms  {desc}  {extra}".rstrip(), flush=True)
            fr["steps"].append(rec)
        a11y_fails = sum((s.get("a11y") or {}).get("fail", 0) for s in fr["steps"])
        if a11y_fails:
            fr["a11yFail"] = a11y_fails
            if fr["status"] == "pass":
                fr["status"] = "fail"
                print(f"    FAIL  a11y: {a11y_fails} accessibility failure(s) (see report)", flush=True)
        fr["ms"] = int((time.monotonic() - t0) * 1000)
        return fr

    def run_all(self, flow_filter: list[str] | None, appearances: list[str]) -> list[dict]:
        flows = [f for f in self.spec["flows"] if not flow_filter or f["name"] in flow_filter]
        if not flows:
            raise SystemExit(f"no flows match {flow_filter}")
        for mode in appearances:
            self.appearance = mode
            print(f"== {mode} appearance: fresh install", flush=True)
            try:
                self.sim.appearance(mode)
                if not self.a.no_install:
                    self.sim.reinstall(Path(self.a.app_copy), erase=self.a.erase)
                    self.pristine = True
            except StepError as e:
                print(f"    FAIL setup: {e}", flush=True)
                self.results.append({"flow": "setup", "appearance": mode, "status": "fail", "ms": 0,
                                     "steps": [{"i": 0, "desc": "appearance + fresh install", "status": "fail",
                                                "error": str(e)}]})
                continue
            for f in flows:
                if mode != appearances[0] and f.get("lightOnly"):
                    continue
                print(f"  -- {f['name']}: {f.get('title', '')}", flush=True)
                self.results.append(self.run_flow(f))
        return self.results


# ----------------------------------------------------------------------------- reporting


def write_report(out: Path, meta: dict, results: list[dict]) -> tuple[Path, Path, bool]:
    ok = all(r["status"] in ("pass", "skip") for r in results)
    j = out / "report.json"
    j.write_text(json.dumps({**meta, "ok": ok, "flows": results}, indent=2))
    lines = [f"# Janus smoke — {'PASS' if ok else 'FAIL'}", "",
             f"- When: {meta['started']}  (total {meta['totalSec']:.0f}s)",
             f"- Device: {meta['device']} `{meta['udid']}`",
             f"- Host load average: {meta['loadAvgStart']:.0f} at start, {meta['loadAvgEnd']:.0f} at end",
             f"- App: `{meta['app']}` (JS bundle built {meta.get('appBuilt', '?')})", f"- Baselines: `{meta['baselines']}`", "",
             "| Flow | Appearance | Result | Time | Diff warnings | A11y (fail / warn / allowed) |",
             "|---|---|---|---|---|---|"]

    def a11y_sum(steps: list[dict]) -> tuple[int, int, int, bool]:
        axs = [s["a11y"] for s in steps if (s.get("a11y") or {}).get("status") in ("pass", "fail")]
        return (sum(a["fail"] for a in axs), sum(a["warn"] for a in axs), sum(a["allowed"] for a in axs),
                bool(axs))

    for r in results:
        warns = sum(1 for s in r["steps"] if s.get("warning"))
        f, w, al, any_ax = a11y_sum(r["steps"])
        ax = f"{f} / {w} / {al}" if any_ax else "-"
        lines.append(f"| {r['flow']} | {r['appearance']} | {r['status'].upper()} | {r['ms'] / 1000:.1f}s | {warns} | {ax} |")
    # Per-flow accessibility issues (light pass), one table per flow that has any.
    for r in results:
        rows = []
        for s in r["steps"]:
            ax = s.get("a11y") or {}
            shot = Path(s.get("screenshot", "")).stem
            for i in ax.get("issues", []):
                sev = "allowed" if i.get("allowed") else i["severity"]
                what = (i["label"] or i["id"] or "-").replace("|", "\\|")[:70]
                detail = (i["detail"] + (f" — allowed: {i['allowed']}" if i.get("allowed") else "")).replace("|", "\\|")
                rows.append(f"| {shot} | {i['rule']} | {sev} | {i['type']} | {what} | {detail} |")
        if rows:
            lines += ["", f"## A11y: {r['flow']} ({r['appearance']})", "",
                      "| Shot | Rule | Severity | Type | Element | Detail |", "|---|---|---|---|---|---|", *rows]
    for r in results:
        lines += ["", f"## {r['flow']} ({r['appearance']}) — {r['status'].upper()}", "",
                  "| # | Step | Result | ms | Diff % | Notes |", "|---|---|---|---|---|---|"]
        for s in r["steps"]:
            note = s.get("error") or s.get("warning") or s.get("note") or s.get("diff") or ""
            if s.get("screenshot"):
                note = f"{note} [shot]({s['screenshot']})".strip()
            if s.get("failureShot"):
                note += f" [failure]({s['failureShot']})"
            desc = s["desc"].replace("|", "\\|")
            note = note.replace("|", "\\|")
            lines.append(f"| {s['i']} | {desc} | {s['status']} | {s.get('ms', '')} | {s.get('diffPct', '')} | {note} |")
    md = out / "report.md"
    md.write_text("\n".join(lines) + "\n")
    return md, j, ok


# ----------------------------------------------------------------------------- CLI


def copy_app(app: Path, dest_root: Path, wait: float) -> Path:
    """Copy the .app to a private dir so a concurrent rebuild can't change it mid-install."""
    deadline = time.monotonic() + wait

    def ready() -> bool:
        # Complete bundle (plist + executable + JS bundle) that nothing has touched for 20s.
        need = [app / "Info.plist", app / "Janus", app / "main.jsbundle"]
        if not all(p.exists() for p in need):
            return False
        newest = max(p.stat().st_mtime for p in [app, *need])
        return time.time() - newest > 20

    while not ready():
        if time.monotonic() > deadline:
            raise SystemExit(f"app bundle not found or still changing: {app}")
        print(f"waiting for {app} (rebuild in progress?)", flush=True)
        time.sleep(10)
    dest = dest_root / "Janus.app"
    if dest.exists():
        shutil.rmtree(dest)
    dest_root.mkdir(parents=True, exist_ok=True)
    run(["ditto", str(app), str(dest)], timeout=300)
    return dest


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", nargs="?", default="run", choices=["run", "ls", "tap", "shot", "audit"])
    ap.add_argument("arg", nargs="?")
    ap.add_argument("--udid", default=os.environ.get("JANUS_SMOKE_UDID", DEFAULT_UDID))
    ap.add_argument("--app", default=str(DEFAULT_APP))
    ap.add_argument("--out", default=None)
    ap.add_argument("--flows-file", default=str(HERE / "flows.json"))
    ap.add_argument("--flows", default=None, help="comma-separated flow names (default: all)")
    ap.add_argument("--appearance", default="light,dark", help="light,dark | light | dark")
    ap.add_argument("--update-baseline", action="store_true", help="overwrite baselines with this run's shots")
    ap.add_argument("--strict-diff", action="store_true", help="fail (not warn) when an image diff exceeds threshold")
    ap.add_argument("--strict-a11y", action="store_true", help="a11y warnings fail too (not just 'fail' rules)")
    ap.add_argument("--no-a11y", action="store_true", help="skip the VoiceOver audit at each shot")
    ap.add_argument("--a11y-allow", default=str(HERE / "a11y-allow.json"), help="a11y allowlist (JSON)")
    ap.add_argument("--erase", action="store_true", help="erase the whole simulator instead of uninstall/reinstall")
    ap.add_argument("--no-install", action="store_true", help="use the already-installed app (keeps state)")
    ap.add_argument("--timeout-scale", type=float, default=1.0,
                    help="multiply every wait/assert timeout (e.g. 2 on a heavily loaded host)")
    ap.add_argument("--wait-app", type=float, default=900, help="seconds to wait for a missing .app (mid-rebuild)")
    a = ap.parse_args(argv)

    sim = Sim(a.udid)
    if a.cmd == "ls":
        for e in sim.snapshot():
            if e["onscreen"] and (e["label"] or e["id"] or e["value"]) and (
                    not a.arg or any(re.search(a.arg, str(e[k])) for k in ("label", "id", "value"))):
                print(f"{e['type']:14} ({e['cx']:4.0f},{e['cy']:4.0f}) {e['frame']['width']:.0f}x"
                      f"{e['frame']['height']:.0f} id={e['id']!r} {e['label'][:90]!r}")
        return 0
    if a.cmd == "audit":
        # Explore: VoiceOver lint of whatever is on screen now (arg: JSON opts, e.g. '{"heading": true}').
        allow = load_a11y_allow(Path(a.a11y_allow))
        issues = a11y_audit(sim.snapshot(), json.loads(a.arg) if a.arg else {})
        for i in issues:
            why = a11y_allowed(i, "*", allow)
            sev = "allowed" if why else i["severity"]
            print(f"{sev:7} {i['rule']:15} {i['type']:12} {i['label'][:60]!r}  {i['detail']}")
        return 1 if any(i["severity"] == "fail" and not a11y_allowed(i, "*", allow) for i in issues) else 0
    if a.cmd == "tap":
        hits = sim.find({"any": a.arg or "."})
        if not hits:
            print("no match")
            return 1
        sim.tap_xy(hits[0]["cx"], hits[0]["cy"])
        print(f"tapped ({hits[0]['cx']:.0f},{hits[0]['cy']:.0f}) {hits[0]['label'][:80]!r}")
        return 0
    if a.cmd == "shot":
        sim.screenshot(Path(a.arg or "/tmp/janus-smoke-shot.png"))
        return 0

    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    a.out = a.out or f"/tmp/janus-smoke/{stamp}"
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    spec = json.loads(Path(a.flows_file).read_text())
    t0 = time.monotonic()
    load0 = os.getloadavg()[0]
    if load0 > 4 * (os.cpu_count() or 8):
        print(f"warning: host load average {load0:.0f} is very high; expect slow/flaky steps "
              f"(consider --timeout-scale 2)", flush=True)

    print(f"booting {a.udid}", flush=True)
    sim.boot()
    sim.status_bar_override()
    if not a.no_install:
        a.app_copy = str(copy_app(Path(a.app), out / "app", a.wait_app))
        print(f"app copied to {a.app_copy}", flush=True)
    js = Path(getattr(a, "app_copy", a.app)) / "main.jsbundle"  # ditto preserves mtimes
    built = _dt.datetime.fromtimestamp(js.stat().st_mtime).isoformat(timespec="seconds") if js.exists() else "?"
    runner = Runner(a, sim, spec)
    flow_filter = [s.strip() for s in a.flows.split(",")] if a.flows else None
    appearances = [s.strip() for s in a.appearance.split(",") if s.strip()]
    try:
        runner.run_all(flow_filter, appearances)
    except KeyboardInterrupt:
        print("interrupted — writing a partial report", flush=True)
        runner.results.append({"flow": "interrupted", "appearance": runner.appearance, "status": "fail",
                               "ms": 0, "steps": []})
    finally:
        try:
            sim.appearance("light")
        except StepError:
            pass
    results = runner.results
    if not a.no_install:
        shutil.rmtree(out / "app", ignore_errors=True)
    meta = {"started": stamp, "udid": a.udid, "device": runner.device, "app": a.app, "appBuilt": built,
            "baselines": str(runner.baseline_dir), "totalSec": time.monotonic() - t0,
            "updateBaseline": a.update_baseline, "loadAvgStart": load0, "loadAvgEnd": os.getloadavg()[0]}
    md, j, ok = write_report(out, meta, results)
    print(f"\n{'PASS' if ok else 'FAIL'} — report: {md}\n                json: {j}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
