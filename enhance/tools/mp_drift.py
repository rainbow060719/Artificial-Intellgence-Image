# -*- coding: utf-8 -*-
"""真人照关键点稳定性：同一张脸的"原图 vs 增强后"用生产检测器（MediaPipe FaceLandmarker）各测一次，
比较 5 点漂移。漂移按眼距归一化（NME），数值越小说明增强越不扰动关键点。

为什么用 MediaPipe 而不是 enhance.js 里的内置检测器：内置检测器是把人脸像素从背景里"抠"出来的
兜底方案，生产链路的真值来自 MediaPipe；衡量"增强前后关键点是否稳定"必须固定一个强检测器，
否则测到的是兜底检测器的抖动，而不是增强的影响。

用法：
    node tools/dump_enhanced.mjs            # 先导出增强图
    python tools/mp_drift.py                # 再复检
结果写 results/mp_stability.{json,md}
"""
import gzip
import json
import math
import os
import sys
import zlib

import numpy as np
from PIL import Image

os.environ.setdefault("GLOG_minloglevel", "2")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

SET = "enhance/testset_photo"
GROUPS = {
    "left_eye": [33, 133, 159, 145],
    "right_eye": [362, 263, 386, 374],
    "nose": [1],
    "mouth_left": [61],
    "mouth_right": [291],
}
ORDER = ["left_eye", "right_eye", "nose", "mouth_left", "mouth_right"]


def load(path, w, h):
    buf = open(path, "rb").read()
    try:
        raw = zlib.decompress(buf)          # Python 端 zlib 压缩（原图）
    except zlib.error:
        raw = gzip.decompress(buf)          # Node 端 gzipSync 压缩（增强图）
    return np.frombuffer(raw, np.uint8).reshape(h, w, 4)[:, :, :3].copy()


def main():
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    model = "enhance/upstream2/public/models/face_landmarker.task"
    base = mp_python.BaseOptions(model_asset_path=model)
    opts = vision.FaceLandmarkerOptions(base_options=base, num_faces=1)

    cases = json.load(open(SET + "/cases.json", encoding="utf-8"))["cases"]
    enh_meta = {r["id"]: r for r in json.load(open("enhance/results/enh_meta_%s.json" % SET.split("/")[-1], encoding="utf-8"))}
    rows = []
    with vision.FaceLandmarker.create_from_options(opts) as det:
        for c in cases:
            # 增强链默认把长边压到 maxSide(768)，原图同尺寸后再比，否则比的是缩放误差
            m = enh_meta[c["id"]]
            W, H = m["width"], m["height"]
            a_rgb = load(f"{SET}/raw/{c["id"]}.rgba.z", c["width"], c["height"])
            if (c["width"], c["height"]) != (W, H):
                a_rgb = np.asarray(Image.fromarray(a_rgb).resize((W, H), Image.LANCZOS))
            b_rgb = load(f"{SET}/enh/{c["id"]}.rgba.z", W, H)
            ra = det.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=a_rgb))
            rb = det.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=b_rgb))
            if not ra.face_landmarks or not rb.face_landmarks:
                rows.append({"id": c["id"], "skipped": True, "foundA": bool(ra.face_landmarks), "foundB": bool(rb.face_landmarks)})
                print(f"{c['id']} 跳过 A={bool(ra.face_landmarks)} B={bool(rb.face_landmarks)}")
                continue

            def five(lm):
                h, w = H, W
                out = []
                for name in ORDER:
                    idxs = GROUPS[name]
                    out.append([sum(lm[i].x * w for i in idxs) / len(idxs), sum(lm[i].y * h for i in idxs) / len(idxs)])
                return np.array(out)

            pa, pb = five(ra.face_landmarks[0]), five(rb.face_landmarks[0])
            iod = math.dist(pa[0], pa[1])
            nme = float(np.mean(np.linalg.norm(pa - pb, axis=1))) / iod
            tilt = math.degrees(math.atan2(pa[1][1] - pa[0][1], pa[1][0] - pa[0][0]))
            tilt_b = math.degrees(math.atan2(pb[1][1] - pb[0][1], pb[1][0] - pb[0][0]))
            rows.append({
                "id": c["id"], "source": c["source"], "skipped": False,
                "nme": round(nme, 4),
                "rollDrift": round(abs(tilt - tilt_b), 2),
                "iodPx": round(iod, 1),
                "maxPtShift": round(float(np.max(np.linalg.norm(pa - pb, axis=1))), 2),
            })
            print(f"{c['id']} nme={nme*100:.2f}% rollDrift={abs(tilt-tilt_b):.2f}° maxShift={rows[-1]['maxPtShift']}px")

    ok = [r for r in rows if not r["skipped"]]
    nme_vals = [r["nme"] for r in ok]
    json.dump({"dataset": SET, "n": len(ok), "rows": rows},
              open("enhance/results/mp_stability.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    mean = sum(nme_vals) / len(nme_vals)
    sd = (sum((v - mean) ** 2 for v in nme_vals) / len(nme_vals)) ** 0.5
    md = [
        "# 真人照增强前后关键点稳定性（MediaPipe 复检）",
        "",
        "同一批照片，先在原图上用生产检测器（MediaPipe FaceLandmarker，478 点）测 5 点，",
        "再在 `enhance.js` 仅光度增强（不裁剪/不对齐）后的图上测一次，比较两组的差异。",
        "NME 按两眼中心距归一化：0% 表示点位完全重合。",
        "",
        f"- 样本：{len(ok)} 张（{SET}，另有 {len(rows)-len(ok)} 张有一侧未检出被跳过）",
        f"- 平均漂移 NME：**{mean*100:.2f}%**（标准差 {sd*100:.2f}%）",
        f"- 最大单点位移中位数：{sorted(r['maxPtShift'] for r in ok)[len(ok)//2]:.1f} px",
        "",
        "| 图 | 来源 | 眼距(px) | 漂移 NME | 最大点位移(px) | 滚转漂移 |",
        "|---|---|---|---|---|---|",
    ]
    for r in ok:
        md.append(f"| {r['id']} | {r['source']} | {r['iodPx']:.0f} | {r['nme']*100:.2f}% | {r['maxPtShift']:.1f} | {r['rollDrift']:.2f}° |")
    open("enhance/results/mp_stability.md", "w", encoding="utf-8").write("\n".join(md) + "\n")
    print(f"\n平均 NME {mean*100:.2f}%（n={len(ok)}），结果已写入 results/mp_stability.{{json,md}}")


if __name__ == "__main__":
    sys.exit(main())
