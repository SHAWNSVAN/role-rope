#!/usr/bin/env python3
"""Generate commit-safe synthetic fixtures and a de-identified trace.

Raw fixtures/trace are local-only inputs under an ignored directory. The output
contains synthetic bytes with the same byte length and line structure, safe
directory/file identifiers, and no source paths or session names.
"""

import argparse
import hashlib
import json
import os
import re
import shutil
from pathlib import Path


def sha_bytes(data):
    return hashlib.sha256(data).hexdigest()


def short_hash(text, length=10):
    return hashlib.sha256(str(text).encode()).hexdigest()[:length]


def line_shape(data):
    return len(data.splitlines())


def synth_text(raw, seed):
    """Same byte length, same newline positions/line count, synthetic ASCII bytes."""
    chunks = raw.splitlines(keepends=True)
    if not chunks:
        return b""
    out = bytearray()
    for index, line in enumerate(chunks):
        if line.endswith(b"\r\n"):
            core = line[:-2]
            ending = b"\r\n"
        elif line.endswith(b"\n"):
            core = line[:-1]
            ending = b"\n"
        else:
            core = line
            ending = b""
        if not core:
            out.extend(core)
            out.extend(ending)
            continue
        tag = f"synthetic-line-{index}-{short_hash(seed, 8)}".encode()
        if len(tag) >= len(core):
            body = tag[: len(core)]
        else:
            repeat = (tag + b" ") * ((len(core) // (len(tag) + 1)) + 1)
            body = repeat[: len(core)]
        out.extend(body)
        out.extend(ending)
    result = bytes(out)
    assert len(result) == len(raw)
    assert len(result.splitlines()) == len(raw.splitlines())
    return result


def sanitize_json_value(value, seed):
    if isinstance(value, dict):
        return {key: sanitize_json_value(item, f"{seed}/{key}") for key, item in value.items()}
    if isinstance(value, list):
        return [sanitize_json_value(item, f"{seed}/{index}") for index, item in enumerate(value)]
    if isinstance(value, str):
        if not value:
            return ""
        tag = f"x-{short_hash(seed, 8)}"
        if len(value) <= len(tag):
            return "x" * len(value)
        return (tag + "-" * len(value))[: len(value)]
    return value


def synth_json(raw, seed):
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except Exception:
        return synth_text(raw, seed)
    cleaned = sanitize_json_value(parsed, seed)
    indent_match = re.search(r"\n([ \t]+)\"", raw.decode("utf-8", errors="ignore"))
    indent = len(indent_match.group(1)) if indent_match else 2
    rendered = json.dumps(cleaned, ensure_ascii=False, indent=indent).encode("utf-8")
    original_lines = raw.splitlines(keepends=True)
    if raw.endswith(b"\n") and not rendered.endswith(b"\n"):
        rendered += b"\n"
    # Keep valid JSON while matching byte/line scale where possible using trailing whitespace.
    if len(rendered) < len(raw):
        rendered += b" " * (len(raw) - len(rendered))
    if len(rendered.splitlines()) < len(original_lines):
        rendered += b"\n" * (len(original_lines) - len(rendered.splitlines()))
    return rendered


def safe_rel_name(name, parent_seed):
    stem, ext = os.path.splitext(name)
    ext = ext if re.fullmatch(r"\.[A-Za-z0-9]{1,8}", ext) else ""
    contract = (
        "manifest.json",
        "dispatch.json",
        "task.md",
        "prd.md",
        "e2e.md",
        "tasks.md",
        "campaign.md",
        "issue.md",
    )
    if name in contract or re.fullmatch(r"verdict-[0-9a-f]{7,64}\.md", name) or re.fullmatch(r"approval[^/]*\.json", name):
        return name
    if re.fullmatch(r"[A-Za-z0-9._-]{1,48}", name) and "rope" not in name:
        return name
    return f"doc-{short_hash(parent_seed + '/' + name, 10)}{ext}"


def build_role_data(raw_root, out_root):
    manifest = {}
    total_in = 0
    total_out = 0
    shape_delta = 0
    if out_root.exists():
        shutil.rmtree(out_root)
    out_root.mkdir(parents=True, exist_ok=True)
    for entry in sorted(os.listdir(raw_root)):
        src = raw_root / entry
        if src.is_dir():
            slug = f"issue-{short_hash(entry, 10)}"
            dest_base = out_root / slug
            dest_base.mkdir(parents=True, exist_ok=True)
            for root, dirs, files in os.walk(src):
                dirs.sort()
                files.sort()
                rel_dir = Path(root).relative_to(src)
                safe_parts = ["/".join(part if re.fullmatch(r"[A-Za-z0-9._-]{1,32}", part) and "rope" not in part else f"dir-{short_hash(part,8)}" for part in rel_dir.parts)]
                dest_dir = dest_base.joinpath(*([safe_parts[0]] if safe_parts and safe_parts[0] else []))
                dest_dir.mkdir(parents=True, exist_ok=True)
                for file_name in files:
                    source_file = Path(root) / file_name
                    raw = source_file.read_bytes()
                    seed = f"{slug}/{rel_dir}/{file_name}"
                    name = safe_rel_name(file_name, seed)
                    out_name = f"issue-{short_hash(entry, 10)}-{file_name}" if "rope" in file_name else name
                    target = dest_dir / out_name
                    synthetic = synth_json(raw, seed) if file_name.endswith(".json") else synth_text(raw, seed)
                    target.write_bytes(synthetic)
                    key = str(target.relative_to(out_root))
                    lines_i, lines_o = line_shape(raw), line_shape(synthetic)
                    if len(raw) != len(synthetic) or lines_i != lines_o:
                        shape_delta += 1
                    total_in += len(raw)
                    total_out += len(synthetic)
                    manifest[key] = {
                        "bytes": len(synthetic),
                        "sourceBytes": len(raw),
                        "lines": lines_o,
                        "sourceLines": lines_i,
                        "sha256": sha_bytes(synthetic),
                    }
        else:
            raw = src.read_bytes()
            name = f"root-{short_hash(entry, 10)}{os.path.splitext(entry)[1]}"
            synthetic = synth_json(raw, entry) if entry.endswith(".json") else synth_text(raw, entry)
            (out_root / name).write_bytes(synthetic)
            total_in += len(raw)
            total_out += len(synthetic)
            manifest[name] = {
                "bytes": len(synthetic),
                "sourceBytes": len(raw),
                "lines": line_shape(synthetic),
                "sourceLines": line_shape(raw),
                "sha256": sha_bytes(synthetic),
            }
    return manifest, {"files": len(manifest), "sourceBytes": total_in, "syntheticBytes": total_out, "shapeDeltaFiles": shape_delta}


def build_evidence(raw_manifest, raw_fixtures, out_evidence):
    if out_evidence.exists():
        shutil.rmtree(out_evidence)
    out_evidence.mkdir(parents=True, exist_ok=True)
    file_map = {}
    entries = {}
    shape_delta = 0
    for seq, item in sorted(raw_manifest.get("evidenceBySeq", {}).items(), key=lambda kv: int(kv[0])):
        raw_path = raw_fixtures / item["path"]
        raw = raw_path.read_bytes()
        digest = sha_bytes(raw)
        if digest not in file_map:
            synth_name = f"syn-{len(file_map) + 1:03d}-{short_hash(digest + seq, 8)}.md"
            synthetic = synth_text(raw, f"evidence-{seq}-{digest}")
            target = out_evidence / synth_name
            target.write_bytes(synthetic)
            file_map[digest] = synth_name
            if len(raw) != len(synthetic) or line_shape(raw) != line_shape(synthetic):
                shape_delta += 1
        synth_name = file_map[digest]
        synthetic_path = out_evidence / synth_name
        synthetic = synthetic_path.read_bytes()
        entries[str(seq)] = {
            "path": f"evidence/files/{synth_name}",
            "bytes": len(synthetic),
            "sourceBytes": len(raw),
            "lines": line_shape(synthetic),
            "sourceLines": line_shape(raw),
            "sha256": sha_bytes(synthetic),
            "resolution": "synthetic-shape-preserving",
        }
    return entries, {"uniqueFiles": len(file_map), "shapeDeltaFiles": shape_delta}


def deidentify_trace(raw_trace):
    trace = json.loads(Path(raw_trace).read_text())
    source_map = {}
    for source in trace["meta"].get("sources", []):
        session = source.get("session", "")
        file_name = source.get("file", "")
        if session not in source_map:
            source_map[session] = f"session-{short_hash('session:' + session, 10)}"
        source["session"] = source_map[session]
        source["file"] = f"log-{short_hash('file:' + file_name, 10)}.jsonl"
        source.pop("sha256", None)
    def safe_issue_path(value):
        if not value:
            return None
        match = re.search(r"\.rope/issues/([^/\s]+)/([^\s'\";|&)]+)", value)
        if match:
            slug = f"issue-{short_hash(match.group(1), 10)}"
            filename = match.group(2)
            ext = os.path.splitext(filename)[1]
            return f".rope/issues/{slug}/doc-{short_hash(slug + '/' + filename, 10)}{ext}"
        return f"doc-{short_hash(str(value), 10)}"
    for step in trace["steps"]:
        case = step.get("case", {})
        if case.get("issue"):
            case["issue"] = safe_issue_path(case["issue"])
        if case.get("issueSlug"):
            case["issueSlug"] = f"issue-{short_hash(case['issueSlug'], 10)}"
        if "base" in case and not re.fullmatch(r"[0-9a-f]{7,40}", str(case["base"])):
            case.pop("base", None)
    trace["meta"]["sourcesRoot"] = "local Pi session store (redacted)"
    return trace


def sanitize_results(raw_dir, out_dir):
    out_dir.mkdir(parents=True, exist_ok=True)
    summary = {"files": []}
    for name in sorted(os.listdir(raw_dir)):
        if not name.endswith(".json"):
            continue
        payload = json.loads((raw_dir / name).read_text())
        for round_result in payload.get("results", []):
            round_result["sandbox"] = "local-temp (removed)"
            for step in round_result.get("steps", []):
                step.pop("outputHead", None)
                step.pop("error", None)
            env = round_result.get("environment", {})
            env.pop("hostSuperRepo", None)
        out_path = out_dir / name
        out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
        summary["files"].append(name)
    return summary


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--raw-fixtures", required=True)
    parser.add_argument("--raw-trace", required=True)
    parser.add_argument("--out-fixtures", required=True)
    parser.add_argument("--out-trace", required=True)
    parser.add_argument("--raw-results", required=True)
    parser.add_argument("--out-results", required=True)
    args = parser.parse_args()
    raw_fixtures = Path(args.raw_fixtures)
    out_fixtures = Path(args.out_fixtures)
    raw_manifest = json.loads((raw_fixtures / "evidence-map.json").read_text())
    out_fixtures.mkdir(parents=True, exist_ok=True)
    entries, ev_stats = build_evidence(raw_manifest, raw_fixtures, out_fixtures / "evidence" / "files")
    role_manifest, role_stats = build_role_data(
        raw_fixtures / "role-data" / "issues", out_fixtures / "role-data" / "issues"
    )
    safe_manifest = {
        "schema": 3,
        "description": "Commit-safe synthetic fixtures preserving byte/line scale and command contract shapes. Raw evidence mapping is local-only and not stored here.",
        "evidenceBySeq": entries,
        "roleData": {
            "sourceCommit": raw_manifest.get("roleData", {}).get("nestedRoleCommit"),
            "path": "role-data/issues",
            "files": role_manifest,
        },
        "syntheticShape": {
            "evidence": ev_stats,
            "roleData": role_stats,
            "semanticEquivalence": "pending independent review; synthetic bytes preserve length/line scale and contract file keys only",
        },
    }
    (out_fixtures / "evidence-map.json").write_text(json.dumps(safe_manifest, indent=1) + "\n")
    trace = deidentify_trace(args.raw_trace)
    Path(args.out_trace).write_text(json.dumps(trace, ensure_ascii=False, indent=1) + "\n")
    results_summary = sanitize_results(Path(args.raw_results), Path(args.out_results))
    print(json.dumps({"evidence": ev_stats, "roleData": role_stats, "results": results_summary}, indent=2))


if __name__ == "__main__":
    main()
