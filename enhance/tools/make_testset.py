#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
生成 20 张带真值的合成人脸测试图，供增强链路的关键点稳定性实验使用。

输出：
  testset/cases.json            每张图的元数据（尺寸、真值关键点、拍摄条件）
  testset/raw/<id>.rgba.z       zlib 压缩的原始 RGBA（W*H*4 字节），Node 直接解压可用，
                                避免依赖 JPEG 解码器，也保证实验输入是确定的像素
  testset/preview/<id>.png      供报告/演示查看的预览图

运行：
  python make_testset.py
"""
import json
import os
import zlib

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEST = os.path.join(BASE, 'testset')
RAW = os.path.join(TEST, 'raw')
PRE = os.path.join(TEST, 'preview')

# 5 点模板（与 enhance.js landmarksFromFace 的局部坐标一致，单位=脸椭圆半径）
LANDMARK_LOCAL = [
    (-0.36, -0.20),   # 左眼
    (0.36, -0.20),    # 右眼
    (0.00, 0.10),     # 鼻尖
    (-0.28, 0.50),    # 左嘴角
    (0.28, 0.50),     # 右嘴角
]

SKINS = [(232, 190, 160), (214, 168, 136), (176, 128, 96), (128, 88, 62)]
HAIRS = [(42, 33, 30), (78, 56, 40), (120, 96, 70)]
CLOTHES = [(64, 78, 104), (110, 96, 84), (40, 44, 52)]
BGS = [(96, 112, 132), (150, 150, 146), (70, 78, 90), (168, 176, 160)]

CASES = [
    # id, w, h, roll, exposure, noise, blur, rx_frac, skin, category
    ('face_01', 720, 960, 0, 1.00, 2.0, 0.6, 0.17, 0, 'normal'),
    ('face_02', 720, 960, 3, 0.95, 2.2, 0.8, 0.17, 1, 'normal'),
    ('face_03', 900, 1200, -4, 1.02, 2.5, 0.7, 0.16, 1, 'normal'),
    ('face_04', 800, 1067, 2, 0.90, 3.0, 1.0, 0.18, 2, 'normal'),
    ('face_05', 720, 960, -2, 0.40, 9.0, 0.8, 0.17, 0, 'lowlight'),
    ('face_06', 720, 960, 5, 0.35, 11.0, 1.0, 0.17, 1, 'lowlight'),
    ('face_07', 900, 1200, -7, 0.42, 8.0, 0.9, 0.16, 3, 'lowlight'),
    ('face_08', 800, 1067, 0, 0.45, 10.0, 1.2, 0.15, 2, 'lowlight'),
    ('face_09', 720, 960, 4, 0.80, 7.0, 1.1, 0.17, 0, 'noisy'),
    ('face_10', 900, 1200, -3, 0.85, 8.0, 1.0, 0.18, 1, 'noisy'),
    ('face_11', 720, 960, 8, 0.78, 7.5, 1.3, 0.16, 2, 'noisy'),
    ('face_12', 800, 1067, -9, 0.88, 6.5, 0.9, 0.17, 3, 'noisy'),
    ('face_13', 900, 1200, 6, 0.92, 3.0, 1.8, 0.17, 0, 'blurry'),
    ('face_14', 900, 1200, -5, 0.90, 3.2, 2.2, 0.16, 1, 'blurry'),
    ('face_15', 720, 960, 10, 0.88, 4.0, 1.6, 0.18, 2, 'blurry'),
    ('face_16', 800, 1067, -11, 0.94, 3.5, 2.0, 0.17, 3, 'blurry'),
    ('face_17', 960, 1280, 2, 1.00, 4.0, 0.8, 0.10, 0, 'small'),
    ('face_18', 960, 1280, -3, 0.85, 6.0, 1.0, 0.11, 1, 'small'),
    ('face_19', 900, 1200, 12, 1.00, 3.0, 0.8, 0.24, 1, 'large'),
    ('face_20', 900, 1200, -13, 0.70, 5.0, 1.0, 0.23, 2, 'large'),
]


def draw_case(w, h, roll_deg, rx_frac, skin_i, rng, aged=False, light_dir=0.0):
    """返回 (PIL.Image, ground_truth_landmarks)"""
    ss = 2  # 超采样抗锯齿
    W, H = w * ss, h * ss
    img = Image.new('RGB', (W, H), tuple(BGS[rng.integers(0, len(BGS))]))
    d = ImageDraw.Draw(img, 'RGBA')

    cx, cy = W * 0.5 + rng.uniform(-0.03, 0.03) * W, H * 0.44 + rng.uniform(-0.02, 0.02) * H
    rx = rx_frac * W
    ry = rx * 1.3
    skin = SKINS[skin_i]
    hair = HAIRS[rng.integers(0, len(HAIRS))]
    cloth = CLOTHES[rng.integers(0, len(CLOTHES))]
    th = np.deg2rad(roll_deg)
    cos, sin = np.cos(th), np.sin(th)

    def T(lx, ly):
        return (cx + cos * lx - sin * ly, cy + sin * lx + cos * ly)

    def ell(e, erx, ery, rgb, alpha=255):
        ex, ey = e
        d.ellipse([ex - erx, ey - ery, ex + erx, ey + ery], fill=tuple(rgb) + (alpha,))

    # 衣物 / 身体
    ell(T(0, ry * 2.15), rx * 1.7, ry * 0.7, cloth)
    ell(T(0, ry * 1.5), rx * 0.52, ry * 0.62, tuple(int(c * 0.94) for c in skin))
    # 头发
    ell(T(0, -ry * 0.6), rx * 1.17, ry * 0.92, hair)
    # 脸
    ell(T(0, 0), rx, ry, skin)
    # 侧光：叠加一层横向渐变明暗
    if light_dir:
        base = np.asarray(img).astype(np.float32)
        ramp = np.linspace(1 + light_dir * 0.35, 1 - light_dir * 0.35, W, dtype=np.float32)[None, :, None]
        base = np.clip(base * ramp, 0, 255).astype(np.uint8)
        img = Image.fromarray(base)
        d = ImageDraw.Draw(img, 'RGBA')
    # 颧骨高光、下颌阴影
    ell(T(-rx * 0.34, ry * 0.1), rx * 0.26, ry * 0.13, (242, 202, 172), 70)
    ell(T(rx * 0.34, ry * 0.1), rx * 0.26, ry * 0.13, (242, 202, 172), 70)
    ell(T(0, ry * 0.8), rx * 0.34, ry * 0.16, (198, 150, 122), 80)
    # 眼窝
    for s in (-1, 1):
        ell(T(s * rx * 0.36, -ry * 0.2), rx * 0.21, ry * 0.13, (194, 148, 120), 120)
    # 眼白/虹膜/眉
    for s in (-1, 1):
        ell(T(s * rx * 0.36, -ry * 0.2), rx * 0.115, ry * 0.07, (250, 250, 252))
        ell(T(s * rx * 0.36, -ry * 0.2), rx * 0.058, ry * 0.058, (56, 40, 34))
        ell(T(s * rx * 0.36, -ry * 0.335), rx * 0.16, ry * 0.032, hair)
    # 鼻影、嘴
    ell(T(rx * 0.04, ry * 0.06), rx * 0.09, ry * 0.17, (190, 144, 118), 110)
    ell(T(0, ry * 0.5), rx * 0.3, ry * 0.1, (178, 94, 90))
    ell(T(0, ry * 0.47), rx * 0.28, ry * 0.022, (120, 58, 56), 220)
    if aged:
        for i in range(-2, 3):
            ell(T(i * rx * 0.12, -ry * 0.45), rx * 0.02, ry * 0.08, (176, 132, 108), 90)

    # 真值关键点（最终分辨率，未超采样）
    gt = []
    for lx, ly in LANDMARK_LOCAL:
        px, py = T(lx * rx, ly * ry)
        gt.append([round(px / ss, 2), round(py / ss, 2)])

    img = img.resize((w, h), Image.LANCZOS)
    return img, gt


def apply_degrade(img, exposure, noise_sigma, blur_sigma, rng):
    arr = np.asarray(img).astype(np.float32) * exposure
    if blur_sigma > 0:
        arr = np.asarray(Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).filter(
            ImageFilter.GaussianBlur(blur_sigma))).astype(np.float32)
    if noise_sigma > 0:
        arr = arr + rng.normal(0, noise_sigma, arr.shape).astype(np.float32)
    return np.clip(arr, 0, 255).astype(np.uint8)


def main():
    os.makedirs(RAW, exist_ok=True)
    os.makedirs(PRE, exist_ok=True)
    meta = []
    for cid, w, h, roll, expo, noise, blur, rx_frac, skin_i, cat in CASES:
        rng = np.random.default_rng(abs(hash(cid)) % (2 ** 31))
        aged = cat in ('blurry', 'large')
        light = float(rng.choice([-0.6, 0.0, 0.6]))
        img, gt = draw_case(w, h, roll, rx_frac, skin_i, rng, aged=aged, light_dir=light)
        arr = apply_degrade(img, expo, noise, blur, rng)
        rgba = np.dstack([arr, np.full((h, w), 255, np.uint8)])

        with open(os.path.join(RAW, cid + '.rgba.z'), 'wb') as f:
            f.write(zlib.compress(rgba.tobytes(), 6))
        Image.fromarray(arr).save(os.path.join(PRE, cid + '.png'))

        meta.append({
            'id': cid, 'width': w, 'height': h, 'category': cat,
            'roll_deg': roll, 'roll_rad': round(float(np.deg2rad(roll)), 6),
            'exposure': expo, 'noise_sigma': noise, 'blur_sigma': blur,
            'rx_frac': rx_frac, 'landmarks': gt,
        })
        print(f'{cid}: {w}x{h} cat={cat} roll={roll} expo={expo} noise={noise} blur={blur}')

    with open(os.path.join(TEST, 'cases.json'), 'w', encoding='utf-8') as f:
        json.dump({'version': 1, 'count': len(meta), 'cases': meta}, f, ensure_ascii=False, indent=2)
    print(f'\n生成完成：{len(meta)} 张 -> {TEST}')


if __name__ == '__main__':
    main()
