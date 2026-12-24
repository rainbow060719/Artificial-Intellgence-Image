# -*- coding: utf-8 -*-
"""把一批真实照片导入成稳定性实验的数据集（cases.json + raw/*.rgba.z）。

真值来源：MediaPipe FaceLandmarker（与网页端同一套 478 点定义）在原图上检出 5 点作为
参考。前提是「原图上的 MediaPipe 结果可信」——它比内置启发式检测器稳得多，也是生产
链路真正使用的检测器。脚本跑完后用：

    EVAL_SET=testset_photo node tools/stability_eval.mjs

用法：
    python tools/import_photos.py --photos D:/photos --out testset_photo
    python tools/import_photos.py --photos D:/photos --max-side 1200 --model <task 路径>

依赖：mediapipe、Pillow、numpy。mediapipe 未装：pip install mediapipe
"""
import argparse
import json
import os
import sys
import zlib

import numpy as np
from PIL import Image

os.environ.setdefault("GLOG_minloglevel", "2")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

# 5 点对应的 FaceLandmarker 索引组（与 public/enhance.js 的 MP 表一致）
GROUPS = {
    "left_eye": [33, 133, 159, 145],
    "right_eye": [362, 263, 386, 374],
    "nose": [1],
    "mouth_left": [61],
    "mouth_right": [291],
}
ORDER = ["left_eye", "right_eye", "nose", "mouth_left", "mouth_right"]


def detect_five_points(detector, mp_img):
    """跑一张图，返回 5 个像素坐标；没人脸返回 None。"""
    res = detector.detect(mp_img)
    if not res.face_landmarks:
        return None
    lm = res.face_landmarks[0]
    h, w = mp_img.height, mp_img.width
    pts = {}
    for name, idxs in GROUPS.items():
        xs = [lm[i].x * w for i in idxs]
        ys = [lm[i].y * h for i in idxs]
        pts[name] = (sum(xs) / len(xs), sum(ys) / len(ys))
    return [[pts[k][0], pts[k][1]] for k in ORDER]


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--photos", required=True, help="照片目录（jpg/png/webp）")
    ap.add_argument("--out", default="testset_photo", help="输出目录")
    ap.add_argument("--max-side", type=int, default=1200, help="长边上限，过大先缩放")
    ap.add_argument("--model", default="", help="face_landmarker.task 路径")
    args = ap.parse_args()

    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    model_path = args.model or os.path.join(
        os.path.dirname(here), "upstream2", "public", "models", "face_landmarker.task"
    )
    if not os.path.exists(model_path):
        sys.exit("找不到模型文件（用 --model 指定）: " + model_path)

    exts = (".jpg", ".jpeg", ".png", ".webp", ".bmp")
    files = sorted(f for f in os.listdir(args.photos) if f.lower().endswith(exts))
    if not files:
        sys.exit("目录里没有图片: " + args.photos)

    os.makedirs(os.path.join(args.out, "raw"), exist_ok=True)
    cases, skipped = [], []

    base = mp_python.BaseOptions(model_asset_path=model_path)
    opts = vision.FaceLandmarkerOptions(base_options=base, num_faces=1)
    with vision.FaceLandmarker.create_from_options(opts) as detector:
        for i, name in enumerate(files, 1):
            path = os.path.join(args.photos, name)
            im = Image.open(path).convert("RGB")
            if max(im.size) > args.max_side:
                sc = args.max_side / max(im.size)
                im = im.resize(
                    (max(1, round(im.width * sc)), max(1, round(im.height * sc))),
                    Image.LANCZOS,
                )
            arr = np.asarray(im)
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=arr)
            pts = detect_five_points(detector, mp_img)
            if pts is None:
                skipped.append(name)
                print(f"[{i}/{len(files)}] {name}: 未检出人脸，跳过")
                continue

            cid = "photo_%02d" % i
            rgba = np.dstack([arr, np.full(arr.shape[:2], 255, np.uint8)])
            with open(os.path.join(args.out, "raw", cid + ".rgba.z"), "wb") as fh:
                fh.write(zlib.compress(rgba.tobytes(), 6))
            cases.append(
                {
                    "id": cid,
                    "source": name,
                    "width": im.width,
                    "height": im.height,
                    "category": "real",
                    "landmarks": [[round(float(x), 2), round(float(y), 2)] for x, y in pts],
                }
            )
            print(f"[{i}/{len(files)}] {name}: 已写入 {cid}")

    with open(os.path.join(args.out, "cases.json"), "w", encoding="utf-8") as fh:
        json.dump(
            {"version": 1, "count": len(cases), "cases": cases},
            fh,
            ensure_ascii=False,
            indent=2,
        )
    print(f"\n完成：{len(cases)} 张入库，{len(skipped)} 张跳过 -> {args.out}")
    if skipped:
        print("跳过：", ", ".join(skipped))


if __name__ == "__main__":
    main()
