"""批量提取、拟合并评估脸型。只在本机处理，不需要大模型 API Key。

    python -m pip install mediapipe pillow numpy
    python tools/extract_landmarks.py samples results
    python tools/extract_landmarks.py results/landmarks check --from-json
    python tools/extract_landmarks.py results/metrics.csv replay --from-csv

推荐 samples/{train,test}/{oval,round,square,long,heart,diamond}/文件.jpg，
同一个人的不同照片请放在同一分区。只有类别目录时按文件内容固定分层留出约 25%。
结果写到指定目录：landmarks/（含人脸信息，勿提交）、metrics.csv、calibration.json
和 report.json。校准只用训练集。复查参数后将 calibration.json 的值填入
shared/faceShape.js 的 CALIBRATION，再运行 npm test。脚本不自动改源码。
"""
import argparse
import csv
import hashlib
import json
import statistics
import subprocess
import sys
from collections import Counter
from contextlib import nullcontext
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / "public/models/face_landmarker.task"
EXTS = {".jpg", ".jpeg", ".png", ".webp"}
LABELS = ("oval", "round", "square", "long", "heart", "diamond")
ALIASES = dict(zip(("鹅蛋脸", "圆脸", "方形脸", "长脸", "心形脸", "菱形脸"), LABELS))
ALIASES.update(oblong="long", 方脸="square", 椭圆脸="oval")
SPLITS = {"training_set": "train", "testing_set": "test", "train": "train", "test": "test"}
# 每个宽度设下限，避免小样本四分位距为零。
MIN_WIDTH = dict(lengthWidthRatio=0.03, jawCheekRatio=0.015, foreheadCheekRatio=0.015,
                 jawAngle=2, chinCheekRatio=0.01)
FIELDS = ["id", "split", "label", "status", "pose_method", "yaw", "pitch", "roll", *MIN_WIDTH,
          "lowerFaceRatio", "chinAngle", "symmetry", "baseline", "prediction", "method"]


def run_js(source, payload):
    """直接调用前端的几何与分类函数，避免在 Python 中维护第二套判定逻辑。"""
    preamble = """
      import { readFileSync } from 'node:fs';
      import { analyzeLandmarks, classify, CALIBRATION } from './shared/faceShape.js';
      const input = JSON.parse(readFileSync(0, 'utf8'));
    """
    proc = subprocess.run(["node", "--input-type=module", "-e", preamble + source],
                          input=json.dumps(payload, allow_nan=False), cwd=ROOT,
                          capture_output=True, encoding="utf-8", check=False)
    if proc.returncode:
        raise RuntimeError(proc.stderr)
    return json.loads(proc.stdout)


def open_detector(model):
    from mediapipe.tasks.python import BaseOptions, vision
    options = vision.FaceLandmarkerOptions(
        base_options=BaseOptions(model_asset_buffer=model.read_bytes()),
        num_faces=2,  # 多人照片不应把第一张脸作为标签对应的人
    )
    return vision.FaceLandmarker.create_from_options(options)


def detect(detector, path):
    import mediapipe as mp
    import numpy as np
    from PIL import Image, ImageOps

    with Image.open(path) as src:
        img = ImageOps.exif_transpose(src).convert("RGB")
        img.thumbnail((1024, 1024))
        frame = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.asarray(img))
        faces = detector.detect(frame).face_landmarks
    if len(faces) != 1:
        return {"status": "multiple_faces" if faces else "no_face"}
    return {"width": frame.width, "height": frame.height,
            "landmarks": [dict(x=p.x, y=p.y, z=p.z) for p in faces[0]]}


def save_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
                    encoding="utf-8")


def assign_splits(rows):
    if all(r["split"] for r in rows):
        return
    if any(r["split"] for r in rows):
        raise ValueError("不能混用已分区和未分区的样本")
    for label in LABELS:
        group = sorted((r for r in rows if r["label"] == label), key=lambda r: r["id"])
        holdout = max(1, round(len(group) / 4)) if len(group) > 1 else 0
        for i, row in enumerate(group):
            row["split"] = "test" if i < holdout else "train"


def collect(args):
    extensions = {".json"} if args.from_json else EXTS
    paths = sorted(p for p in args.src.rglob("*") if p.is_file() and p.suffix.lower() in extensions)
    if not paths:
        raise ValueError("没有找到符合格式的文件")
    rows, seen = [], {}
    with (nullcontext() if args.from_json else open_detector(args.model)) as detector:
        for path in paths:
            record = json.loads(path.read_text(encoding="utf-8")) if args.from_json else {}
            label = record.get("label", path.parent.name).strip().lower()
            label = ALIASES.get(label, label)
            split = SPLITS.get(record.get("split", path.parent.parent.name.lower()), "")
            if label not in LABELS:
                raise ValueError(f"未知脸型标签 {label}：{path.name}")
            if args.from_json:
                raw = json.dumps(record.get("landmarks", record), sort_keys=True).encode()
            else:
                raw = path.read_bytes()
            digest = hashlib.sha256(raw).hexdigest()
            if digest in seen:
                if seen[digest] != (label, split):
                    raise ValueError(f"发现跨标签或跨分区的重复样本：{path.name}")
                print(f"去重：{path.name}", file=sys.stderr)
                continue
            seen[digest] = (label, split)
            if detector is not None:
                try:
                    record = detect(detector, path)
                except (OSError, ValueError, RuntimeError) as error:
                    print(f"读取或检测失败 {path.name}：{error}", file=sys.stderr)
                    record = {"status": "read_error"}
            rows.append({**record, "id": record.get("id", digest[:16]), "label": label, "split": split})
    assign_splits(rows)
    if not args.from_json:
        for row in rows:
            save_json(args.out / "landmarks" / row["split"] / row["label"] / (row["id"] + ".json"), row)
    return run_js("""
      function angles(pose) {
        if (!pose) return {};
        const { yaw, pitch, roll, method } = pose;
        return { yaw, pitch, roll, pose_method: method };
      }
      console.log(JSON.stringify(input.map(({ id, label, split, status, landmarks, width, height }) => {
        const row = { id, label, split };
        if (status && status !== 'ok') return { ...row, status };
        try {
          const { metrics, pose } = analyzeLandmarks(landmarks, width, height);
          return { ...row, ...metrics, ...angles(pose), status: 'ok' };
        } catch (err) {
          return { ...row, ...angles(err.pose), status: err.code === 'POSE_RETAKE' ? 'pose_retake' : 'invalid' };
        }
      })));
    """, rows)


def fit(training):
    groups = {label: [r for r in training if r["label"] == label] for label in LABELS}
    if any(len(group) < 4 for group in groups.values()):
        return None  # 数据不足时只评估当前代码，避免给缺少样本的类别编造参数
    centers = {label: {} for label in LABELS}
    widths = {}
    for key, floor in MIN_WIDTH.items():
        spreads = []
        for label, group in groups.items():
            q1, q2, q3 = statistics.quantiles([r[key] for r in group], n=4, method="inclusive")
            centers[label][key] = round(q2, 6)
            spreads.append(q3 - q1)
        widths[key] = round(max(statistics.median(spreads), floor), 6)
    return {"width": widths, "centers": centers}


def summarize(test, field):
    matrix = {label: dict.fromkeys(LABELS, 0) for label in LABELS}
    for row in test:
        matrix[row["label"]][row[field]] += 1
    hits = sum(matrix[k][k] for k in LABELS)
    recall = {k: matrix[k][k] / sum(v.values()) if sum(v.values()) else None
              for k, v in matrix.items()}
    return {"correct": hits, "total": len(test), "accuracy": hits / len(test) if test else None,
            "recall": recall, "confusion_true_by_predicted": matrix}


def evaluate(rows, out):
    if not rows or len({r["id"] for r in rows if r["id"]}) != len(rows):
        raise ValueError("样本为空或出现重复 ID，请检查输入")
    for row in rows:
        if row["label"] not in LABELS or row["split"] not in ("train", "test"):
            raise ValueError("无效标签或分区")
        if row["status"] not in ("ok", "no_face", "multiple_faces", "read_error", "pose_retake", "invalid"):
            raise ValueError("无法识别的样本状态")
    valid = [r for r in rows if r["status"] == "ok"]
    training = [r for r in valid if r["split"] == "train"]
    calibration = fit(training)
    if not calibration:
        print("部分脸型的有效训练样本少于 4 张，跳过拟合，仅评估现有参数。")
    predictions = run_js("""
      const calibration = input.calibration ?? CALIBRATION;
      console.log(JSON.stringify(input.rows.map(row => {
        const { type, method } = classify(row, calibration);
        return { baseline: classify(row, null).type, prediction: type, method };
      })));
    """, {"calibration": calibration, "rows": valid})
    for row, pred in zip(valid, predictions):
        row.update(pred)
    test = [r for r in valid if r["split"] == "test"]
    total = sum(r["split"] == "test" for r in rows)
    result = summarize(test, "prediction")
    report = {
        "status_by_split": {s: dict(Counter(r["status"] for r in rows if r["split"] == s))
                            for s in ("train", "test")},
        "train_counts": dict(Counter(r["label"] for r in training)),
        "fitted": calibration is not None, "test_coverage": len(test) / total if total else None,
        "prior_same_metrics": summarize(test, "baseline"), "classifier": result,
        "correct_over_all_test": result["correct"] / total if total else None,
    }
    out.mkdir(parents=True, exist_ok=True)
    save_json(out / "report.json", report)
    save_json(out / "calibration.json", calibration)
    with (out / "metrics.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows({k: row.get(k, "") for k in FIELDS} for row in rows)
    print(f"共 {len(rows)} 张，有效训练 {len(training)} 张，测试通过 {len(test)}/{total} 张")
    if test:
        print(f"测试准确率 {result['correct']}/{len(test)} = {result['accuracy']:.2%}")
    else:
        print("无有效测试样本，无法计算准确率")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("src", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--model", type=Path, default=MODEL)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--from-json", action="store_true", help="读取已导出的关键点目录")
    modes.add_argument("--from-csv", action="store_true", help="从指标表复算，忽略旧的预测列")
    args = parser.parse_args()
    if args.from_csv:
        with args.src.open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        for row in rows:
            for field in ("baseline", "prediction", "method"):
                row.pop(field, None)
            if row["status"] == "ok":
                for key in MIN_WIDTH:
                    number = float(row[key])
                    row[key] = int(number) if number.is_integer() else number
    else:
        rows = collect(args)
    evaluate(rows, args.out)


if __name__ == "__main__":
    main()
