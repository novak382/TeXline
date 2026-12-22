# 引导演示资料 / Sources for the introduction

引导主题按功能组织，学科仅决定演示任务。文稿均为独立工作副本，不使用个人论文。数学、物理及工程推导由本项目自行撰写，未冒充已发表论文或实测成果。
The introduction is organized by writing tasks. Original exposition is distinguished from reused images, public observations and bibliographic facts.

## 天体物理影像与宇宙学参数 / Astrophysics imagery and cosmological parameters

James Webb Space Telescope (JWST) NIRCam/MIRI public-release observations by NASA, ESA, CSA, and STScI (public domain / CC BY 4.0 attribution):
- Carina Nebula "Cosmic Cliffs" (NGC 3324, `weic2205a`): [ESA/Webb release](https://esawebb.org/images/weic2205a/)
- Stephan's Quintet compact galaxy group (`weic2208a`): [ESA/Webb release](https://esawebb.org/images/weic2208a/)

Cosmological parameters cited in the sample Beamer slide are taken verbatim from Planck Collaboration (2020), "Planck 2018 results. VI. Cosmological parameters," *Astronomy & Astrophysics* 641, A6 (Table 2, TT,TE,EE+lowE+lensing base-$\Lambda$CDM: $H_0 = 67.4 \pm 0.5\ \mathrm{km\,s^{-1}\,Mpc^{-1}}$, $\Omega_m = 0.315 \pm 0.007$, $\Omega_\Lambda = 0.685 \pm 0.007$, $t_0 = 13.797 \pm 0.023\ \mathrm{Gyr}$), DOI `10.1051/0004-6361/201833910`.

## 器物图版与碳十四校准曲线 / Archaeological illustration & radiocarbon calibration

The Metropolitan Museum of Art, *Bronze mirror*, Etruscan, ca. 450–420 BCE, accession 22.139.84 (Length 23.2 cm, Diameter 17.5 cm, Gallery 170). Rogers Fund, 1922. Museum image supplied under the Met Open Access public-domain / CC0 policy. The catalogue describes Achilles and Memnon and the retrieval of Memnon by Eos. No findspot or excavation context is invented.

- [馆藏记录 / Collection record](https://www.metmuseum.org/art/collection/search/251256)
- [原图 / Original photograph](https://images.metmuseum.org/CRDImages/gr/original/DP254625.jpg)
- [开放使用 / Open Access](https://www.metmuseum.org/about-the-met/policies-and-documents/open-access)

IntCal20 Northern Hemisphere Radiocarbon Age Calibration Curve (`intcal20.14c`, 1000–200 BCE slice plotted natively via `pgfplots` alongside the Hallstatt Plateau and 450–420 BCE window): Reimer, P. J., et al. (2020), "The IntCal20 Northern Hemisphere Radiocarbon Age Calibration Curve (0–55 cal kBP)," *Radiocarbon* 62(4), 725–757, DOI `10.1017/RDC.2020.41`.
- [公开校准曲线 / Calibration curve dataset](https://www.intcal.org/curves/intcal20.14c)

## 公开观测与重算表格 / Public observations and a recomputed table

Kristen Gorman and Palmer Station LTER collected the penguin observations in 2007–2009. The CC0 data are distributed through *palmerpenguins* by Allison Horst, Alison Hill and Kristen Gorman. The source CSV contains 344 rows; excluding missing body mass or flipper length leaves 342 observations. Species-specific counts and arithmetic means are recalculated from that file; mass is converted from g to kg. The editing operation rounds the Adelie mean from 3.700662251655629 kg to 3.701 kg. It does not change a measured observation. Horizontal grouping rules and other values remain intact.

- [数据、署名和 CC0 / Data, credit and CC0](https://github.com/allisonhorst/palmerpenguins)
- [原研究 / Original study: Gorman, Williams & Fraser (2014), PLOS ONE 9(3), e90081](https://doi.org/10.1371/journal.pone.0090081)

The recreated summary is not claimed to be a table reproduced verbatim from the paper. The original study is open access under CC BY; the manuscript uses the public data and bibliographic facts, not copied article prose.

## 本地文献 / Local bibliography

Elinor Ostrom (2009), “A General Framework for Analyzing Sustainability of Social-Ecological Systems,” *Science* 325(5939), 419–422, DOI 10.1126/science.1172133. Page 419 supports the distinction among resource systems, resource units, users and governance systems. The argument shown is independently paraphrased; the article's text and figures are not redistributed.

Elinor Ostrom (1990), *Governing the Commons: The Evolution of Institutions for Collective Action*. Cambridge University Press, DOI 10.1017/CBO9780511807763. The bibliography demonstrates two genuine works by the same author, retaining the chosen year and page locator during search.

- [作者机构书目 / Author's institutional bibliography](https://www.ostromworkshop.indiana.edu/library/index.html)
- [文章元数据 / Article metadata](https://pubmed.ncbi.nlm.nih.gov/19628857/)
- [图书元数据 / Publisher's book record](https://www.cambridge.org/core/books/governing-the-commons/7AB7AE11BADA84409C34815CC288CD79)

## 自写推导 / Original exposition

The operator-norm manuscript gives a complete deterministic variational proof of a rank-one perturbation bound. The physics manuscript derives free decay and energy dissipation for a damped oscillator. The Beamer talk explains synchronous shortest-path relaxation, its path-length invariant and the negative-cycle assumption; its TikZ network has a direct cost 8 and a two-edge cost 2+3=5. These texts and diagrams are dedicated to CC0 by their author for this project. They report no new experiment, authorship by another scholar, or novel mathematical result.

机器可读来源、原始文件哈希及改编说明见同目录 `onboarding-sources.json`。The adjacent `onboarding-sources.json` records source hashes and adaptations.
