# 真人照增强前后关键点稳定性（MediaPipe 复检）

同一批照片，先在原图上用生产检测器（MediaPipe FaceLandmarker，478 点）测 5 点，
再在 `enhance.js` 仅光度增强（不裁剪/不对齐）后的图上测一次，比较两组的差异。
NME 按两眼中心距归一化：0% 表示点位完全重合。

- 样本：20 张（face-enhance/testset_photo，另有 0 张有一侧未检出被跳过）
- 平均漂移 NME：**0.39%**（标准差 0.12%）
- 最大单点位移中位数：0.7 px

| 图 | 来源 | 眼距(px) | 漂移 NME | 最大点位移(px) | 滚转漂移 |
|---|---|---|---|---|---|
| photo_01 | 1.jpg | 125 | 0.53% | 1.1 | 0.04° |
| photo_02 | 2.jpg | 137 | 0.48% | 0.8 | 0.08° |
| photo_03 | 3572087_1425692357926.jpg | 105 | 0.52% | 1.1 | 0.02° |
| photo_04 | ChMkLGSuF32Ib-wGAAIXyCiNQrUAASjZACtMQcAAhfg753.jpg | 109 | 0.33% | 0.5 | 0.27° |
| photo_05 | FaceMakeup6.jpg | 83 | 0.41% | 0.6 | 0.01° |
| photo_06 | FaceTidyup6.jpg | 78 | 0.44% | 0.5 | 0.25° |
| photo_07 | O.jpg | 87 | 0.20% | 0.2 | 0.08° |
| photo_08 | O1.jpg | 133 | 0.35% | 0.6 | 0.07° |
| photo_09 | OIP-C (1).jpg | 82 | 0.41% | 0.6 | 0.06° |
| photo_10 | OIP-C.jpg | 143 | 0.10% | 0.2 | 0.02° |
| photo_11 | R-C (1).jpg | 154 | 0.44% | 1.0 | 0.19° |
| photo_12 | R-C (2).jpg | 149 | 0.40% | 0.7 | 0.07° |
| photo_13 | R-C.jpg | 186 | 0.41% | 1.2 | 0.28° |
| photo_14 | aHR0cHM6Ly9tbWJpei5xcGljLmNuL3N6X21tYml6X3BuZy9rT1ROa2ljNWdWQkhvb2FGb3FzeW9pY2NKRElLTHhsNnBYalM2cTZGdHR2RmZBMW1neGNEYXpYVEZQaGVwajAwQkJkalpiREFkaWNZU3N1RmsyTzVDVXBUQS82NDA.jpg | 189 | 0.16% | 0.4 | 0.07° |
| photo_15 | face01.jpg | 252 | 0.33% | 2.0 | 0.18° |
| photo_16 | man-1129953_1280.jpg | 101 | 0.50% | 0.8 | 0.36° |
| photo_17 | t01b801e8d562e7f1a2.jpg | 83 | 0.33% | 0.4 | 0.06° |
| photo_18 | veer-123154948.jpg | 104 | 0.40% | 0.8 | 0.07° |
| photo_19 | veer-158116090.jpg | 60 | 0.61% | 0.8 | 0.11° |
| photo_20 | veer-353817088.jpg | 51 | 0.36% | 0.2 | 0.01° |
