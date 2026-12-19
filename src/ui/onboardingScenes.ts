import { escHtml } from './dom';
import { type Lang, type MessageKey, tr } from './i18n';

export type OnboardingSceneId = 'workspace' | 'ai' | 'sync' | 'tables' | 'beamer' | 'focus';

const MONO = "'Geist Mono', ui-monospace, Consolas, monospace";
const SANS = "'Geist', 'Noto Sans SC', -apple-system, 'Segoe UI', sans-serif";
const SERIF = "Georgia, 'Noto Serif SC', 'Times New Roman', serif";

function txt(lang: Lang, key: MessageKey): string {
  return escHtml(tr(lang, key));
}

function renderWorkspaceScene(lang: Lang): string {
  return `<svg class="ob-svg-scene ob-scene-workspace" viewBox="0 0 1120 630" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${txt(lang, 'obScene.wsAria')}">
    <defs>
      <clipPath id="ob-ws-lclip"><rect x="68" y="64" width="474" height="502" rx="14"/></clipPath>
      <clipPath id="ob-ws-rclip"><rect x="578" y="64" width="474" height="502" rx="14"/></clipPath>
    </defs>

    <!-- Left Window: Minimal Monospace LaTeX Source -->
    <g class="ob-svg-win">
      <rect x="68" y="64" width="474" height="502" rx="14" class="ob-v-surface ob-v-stroke"/>
      <g clip-path="url(#ob-ws-lclip)">
        <rect x="68" y="64" width="474" height="42" class="ob-v-chrome"/>
        <line x1="68" y1="106" x2="542" y2="106" class="ob-v-hairline"/>
        <!-- Subtle top chrome -->
        <circle cx="90" cy="85" r="4.5" class="ob-v-dot"/>
        <circle cx="105" cy="85" r="4.5" class="ob-v-dot"/>
        <text x="128" y="89.5" font-family="${SANS}" font-size="13" font-weight="500" class="ob-v-ink">${txt(lang, 'obScene.wsFile')}</text>
        <rect x="494" y="74" width="32" height="22" rx="6" class="ob-v-accent-fill"/>
        <polygon points="507,80.5 507,89.5 515,85" fill="#ffffff"/>

        <!-- Active SyncTeX source line pulse -->
        <rect x="68" y="250" width="474" height="32" class="ob-v-sync-band ob-anim-sync-src"/>
        <rect x="68" y="250" width="3" height="32" class="ob-v-accent-fill ob-anim-sync-src"/>

        <!-- Line numbers -->
        <g font-family="${MONO}" font-size="12.5" class="ob-v-muted" text-anchor="end">
          <text x="104" y="144">18</text>
          <text x="104" y="176">19</text>
          <text x="104" y="208">20</text>
          <text x="104" y="240">21</text>
          <text x="104" y="272">22</text>
          <text x="104" y="304">23</text>
          <text x="104" y="336">24</text>
          <text x="104" y="368">25</text>
          <text x="104" y="400">26</text>
          <text x="104" y="432">27</text>
        </g>

        <!-- Crisp LaTeX source lines -->
        <g font-family="${MONO}" font-size="13.2">
          <text x="122" y="144"><tspan class="ob-v-accent">\\section</tspan><tspan class="ob-v-ink">{Spectral Gap Bounds}</tspan></text>
          <text x="122" y="176" class="ob-v-muted">% Non-backtracking operator B</text>
          <text x="122" y="208"><tspan class="ob-v-accent">\\begin</tspan><tspan class="ob-v-ink">{theorem}[Spectral Bound]</tspan></text>
          <text x="122" y="240"><tspan class="ob-v-ink">  </tspan><tspan class="ob-v-accent">\\label</tspan><tspan class="ob-v-ink">{thm:gap}</tspan></text>
          <text x="122" y="272" class="ob-v-ink">  $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)}$</text>
          <text x="122" y="304" class="ob-v-ink">    + O_{\\mathbb{P}}(n^{-1/3}).$</text>
          <text x="122" y="336"><tspan class="ob-v-accent">\\end</tspan><tspan class="ob-v-ink">{theorem}</tspan></text>
          <text x="122" y="400"><tspan class="ob-v-accent">\\begin</tspan><tspan class="ob-v-ink">{proof}</tspan></text>
          <text x="122" y="432"><tspan class="ob-v-ink">  Apply </tspan><tspan class="ob-v-accent">\\eqref</tspan><tspan class="ob-v-ink">{eq:ihara} to $B$.</tspan></text>
        </g>

        <!-- Caret blink -->
        <rect x="378" y="257" width="1.8" height="18" rx="0.9" class="ob-v-accent-fill ob-anim-caret"/>
      </g>
    </g>

    <!-- Right Window: Pure-White Typeset PDF Paper -->
    <g class="ob-svg-win">
      <rect x="578" y="64" width="474" height="502" rx="14" class="ob-v-chrome ob-v-stroke"/>
      <g clip-path="url(#ob-ws-rclip)">
        <rect x="578" y="64" width="474" height="42" class="ob-v-chrome"/>
        <line x1="578" y1="106" x2="1052" y2="106" class="ob-v-hairline"/>
        <text x="602" y="89.5" font-family="${SANS}" font-size="13" font-weight="500" class="ob-v-ink">${txt(lang, 'obScene.wsPdfFile')}</text>
        <text x="1028" y="89.5" font-family="${MONO}" font-size="12" class="ob-v-muted" text-anchor="end">100%</text>

        <!-- Authentic pure-white TeX folio sheet -->
        <rect x="614" y="128" width="402" height="412" rx="6" class="ob-v-paper ob-v-paper-stroke"/>

        <!-- PDF SyncTeX soft hit highlight -->
        <rect x="642" y="258" width="346" height="84" rx="5" class="ob-v-sync-band ob-anim-sync-pdf"/>
        <rect x="642" y="258" width="3" height="84" rx="1.5" class="ob-v-accent-fill ob-anim-sync-pdf"/>

        <!-- Authentic TeX typography inside folio -->
        <text x="656" y="182" font-family="${SERIF}" font-size="16.5" font-weight="700" class="ob-v-paper-ink">${txt(lang, 'obScene.wsPdfHeading')}</text>
        <line x1="656" y1="196" x2="972" y2="196" stroke="rgba(15,23,42,0.08)" stroke-width="1"/>
        <rect x="656" y="214" width="312" height="5" rx="2.5" fill="rgba(15,23,42,0.12)"/>
        <rect x="656" y="229" width="268" height="5" rx="2.5" fill="rgba(15,23,42,0.10)"/>

        <text x="656" y="280" font-family="${SERIF}" font-size="13.5" font-weight="700" class="ob-v-paper-ink">${txt(lang, 'obScene.wsPdfThm')}</text>
        <text x="656" y="302" font-family="${SERIF}" font-size="12.5" font-style="italic" class="ob-v-paper-ink2">${txt(lang, 'obScene.wsPdfBody')}</text>
        <text x="814" y="330" font-family="${SERIF}" font-size="15.5" font-style="italic" class="ob-v-paper-ink" text-anchor="middle">|λ₂(B)| ≤ √ρ(B) + Oₚ(n⁻¹/³)</text>
        <text x="974" y="330" font-family="${SERIF}" font-size="12.5" class="ob-v-paper-muted" text-anchor="end">(1)</text>

        <rect x="656" y="370" width="300" height="5" rx="2.5" fill="rgba(15,23,42,0.11)"/>
        <rect x="656" y="386" width="318" height="5" rx="2.5" fill="rgba(15,23,42,0.11)"/>
        <rect x="656" y="402" width="244" height="5" rx="2.5" fill="rgba(15,23,42,0.09)"/>

        <!-- Subtle floating dock -->
        <rect x="752" y="492" width="126" height="28" rx="14" class="ob-v-surface ob-v-stroke"/>
        <text x="815" y="510" font-family="${MONO}" font-size="11.5" class="ob-v-ink2" text-anchor="middle">1 / 8  ·  100%</text>
      </g>
    </g>

    <!-- Bidirectional SyncTeX bridge indicator -->
    <g class="ob-anim-sync-bridge">
      <line x1="542" y1="266" x2="640" y2="298" class="ob-v-accent-stroke" stroke-width="1.6" stroke-dasharray="5 4"/>
      <circle cx="542" cy="266" r="4" class="ob-v-accent-fill"/>
      <circle cx="640" cy="298" r="4" class="ob-v-accent-fill"/>
      <rect x="484" y="516" width="152" height="28" rx="14" class="ob-v-surface ob-v-stroke"/>
      <text x="560" y="534" font-family="${SANS}" font-size="11.8" font-weight="500" class="ob-v-accent" text-anchor="middle">${txt(lang, 'obScene.wsSyncTag')}</text>
    </g>
  </svg>`;
}

function renderAiScene(lang: Lang): string {
  return `<svg class="ob-svg-scene ob-scene-ai" viewBox="0 0 1120 630" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${txt(lang, 'obScene.aiAria')}">
    <defs>
      <clipPath id="ob-ai-clip"><rect x="96" y="56" width="928" height="518" rx="16"/></clipPath>
    </defs>

    <!-- Main minimalist document + inline Track Changes studio -->
    <g class="ob-svg-win">
      <rect x="96" y="56" width="928" height="518" rx="16" class="ob-v-surface ob-v-stroke"/>
      <g clip-path="url(#ob-ai-clip)">
        <rect x="96" y="56" width="928" height="44" class="ob-v-chrome"/>
        <line x1="96" y1="100" x2="1024" y2="100" class="ob-v-hairline"/>
        <text x="128" y="83" font-family="${MONO}" font-size="13" font-weight="500" class="ob-v-ink">paper.tex</text>
        <text x="994" y="83" font-family="${SANS}" font-size="12" class="ob-v-muted" text-anchor="end">${txt(lang, 'obScene.aiSafeNote')}</text>

        <!-- Line numbers -->
        <g font-family="${MONO}" font-size="13" class="ob-v-muted" text-anchor="end">
          <text x="142" y="146">18</text>
          <text x="142" y="182">19</text>
          <text x="142" y="218">20</text>
          <text x="142" y="254">21</text>
          <text x="142" y="290">22</text>
        </g>

        <!-- Source code with inline archival Track Changes diff -->
        <g font-family="${MONO}" font-size="14">
          <text x="164" y="146"><tspan class="ob-v-accent">\\section</tspan><tspan class="ob-v-ink">{Spectral Gap Estimates}</tspan></text>
          <text x="164" y="182" class="ob-v-ink">By the Ihara--Bass determinant identity,</text>
          <text x="164" y="218"><tspan class="ob-v-accent">\\begin</tspan><tspan class="ob-v-ink">{theorem}</tspan><tspan class="ob-v-accent">\\label</tspan><tspan class="ob-v-ink">{thm:gap}</tspan></text>

          <!-- Line 21: inline diff hunk -->
          <text x="164" y="254" class="ob-v-ink">  $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)}$ </text>
          <g class="ob-anim-ai-del">
            <rect x="492" y="236" width="144" height="26" rx="5" class="ob-v-del-bg"/>
            <text x="500" y="254" class="ob-v-del-ink" text-decoration="line-through">+ o_{\\mathbb{P}}(1)</text>
          </g>
          <g class="ob-anim-ai-add">
            <rect x="646" y="236" width="212" height="26" rx="5" class="ob-v-add-bg"/>
            <text x="654" y="254" class="ob-v-add-ink">+ O_{\\mathbb{P}}(n^{-1/3})</text>
          </g>

          <text x="164" y="290"><tspan class="ob-v-accent">\\end</tspan><tspan class="ob-v-ink">{theorem}</tspan></text>
        </g>

        <!-- Divider into quiet Track Changes review card -->
        <line x1="96" y1="336" x2="1024" y2="336" class="ob-v-hairline"/>
        <rect x="96" y="336" width="928" height="238" class="ob-v-chrome"/>

        <text x="132" y="370" font-family="${SANS}" font-size="13.5" font-weight="600" class="ob-v-ink">${txt(lang, 'obScene.aiHeader')}</text>
        <text x="988" y="370" font-family="${SANS}" font-size="12.5" font-weight="500" class="ob-v-accent" text-anchor="end">${txt(lang, 'obScene.aiPending')}</text>

        <!-- Hunk review card -->
        <rect x="132" y="388" width="856" height="158" rx="11" class="ob-v-surface ob-v-stroke"/>
        <text x="154" y="416" font-family="${SANS}" font-size="12.5" font-weight="550" class="ob-v-accent">${txt(lang, 'obScene.aiSource')}</text>
        <text x="966" y="416" font-family="${MONO}" font-size="12" class="ob-v-muted" text-anchor="end">Ln 21</text>

        <!-- Compact red / green mini diff strips -->
        <rect x="154" y="430" width="812" height="28" rx="5" class="ob-v-del-bg"/>
        <text x="168" y="449" font-family="${MONO}" font-size="13" class="ob-v-del-ink">−  $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + o_{\\mathbb{P}}(1)$</text>

        <rect x="154" y="462" width="812" height="28" rx="5" class="ob-v-add-bg"/>
        <text x="168" y="481" font-family="${MONO}" font-size="13" class="ob-v-add-ink">+  $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + O_{\\mathbb{P}}(n^{-1/3})$</text>

        <!-- Action buttons -->
        <rect x="812" y="502" width="70" height="30" rx="7" class="ob-v-surface ob-v-stroke"/>
        <text x="847" y="521.5" font-family="${SANS}" font-size="12.5" font-weight="500" class="ob-v-ink2" text-anchor="middle">${txt(lang, 'obScene.aiReject')}</text>

        <g class="ob-anim-ai-accept">
          <rect x="892" y="502" width="74" height="30" rx="7" class="ob-v-accent-fill"/>
          <text x="929" y="521.5" font-family="${SANS}" font-size="12.5" font-weight="500" fill="#ffffff" text-anchor="middle">${txt(lang, 'obScene.aiAccept')}</text>
        </g>
      </g>
    </g>
  </svg>`;
}

function renderSyncScene(lang: Lang): string {
  return `<svg class="ob-svg-scene ob-scene-sync" viewBox="0 0 1120 630" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${txt(lang, 'obScene.syncAria')}">
    <!-- Left Card: Spotless Sync Folder -->
    <g class="ob-svg-win">
      <rect x="82" y="88" width="388" height="230" rx="15" class="ob-v-surface ob-v-stroke"/>
      <text x="112" y="130" font-family="${SANS}" font-size="15" font-weight="600" class="ob-v-ink">${txt(lang, 'obScene.syncCloudTitle')}</text>
      <text x="112" y="152" font-family="${SANS}" font-size="12.5" class="ob-v-muted">${txt(lang, 'obScene.syncCloudSub')}</text>
      <line x1="112" y1="170" x2="440" y2="170" class="ob-v-hairline"/>

      <!-- Only clean source & published PDF -->
      <rect x="112" y="188" width="328" height="44" rx="9" class="ob-v-chrome"/>
      <rect x="128" y="201" width="16" height="18" rx="2.5" class="ob-v-accent-stroke" fill="none" stroke-width="1.6"/>
      <text x="156" y="215" font-family="${MONO}" font-size="13.5" class="ob-v-ink">paper.tex</text>

      <rect x="112" y="244" width="328" height="44" rx="9" class="ob-v-add-bg ob-anim-sync-dest"/>
      <rect x="128" y="257" width="16" height="18" rx="2.5" class="ob-v-add-stroke" fill="none" stroke-width="1.6"/>
      <text x="156" y="271" font-family="${MONO}" font-size="13.5" class="ob-v-add-ink">paper.pdf</text>
      <path d="M412 266 l5 5 l10 -11" fill="none" class="ob-v-add-stroke" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </g>

    <!-- Bottom-Left Card: Local Isolated .texline-cache -->
    <g class="ob-svg-win">
      <rect x="82" y="346" width="388" height="196" rx="15" class="ob-v-chrome ob-v-stroke"/>
      <text x="112" y="386" font-family="${SANS}" font-size="14.5" font-weight="600" class="ob-v-ink">${txt(lang, 'obScene.syncCacheTitle')}</text>
      <text x="112" y="408" font-family="${SANS}" font-size="12" class="ob-v-muted">${txt(lang, 'obScene.syncCacheSub')}</text>
      <line x1="112" y1="424" x2="440" y2="424" class="ob-v-hairline"/>

      <g font-family="${MONO}" font-size="12" class="ob-v-ink2">
        <rect x="112" y="440" width="156" height="32" rx="7" class="ob-v-surface ob-v-stroke"/>
        <text x="126" y="460.5">.texline-cache/</text>
        <rect x="278" y="440" width="162" height="32" rx="7" class="ob-v-surface ob-v-stroke"/>
        <text x="292" y="460.5">paper.synctex.gz</text>
        <rect x="112" y="482" width="104" height="30" rx="7" class="ob-v-surface ob-v-stroke"/>
        <text x="126" y="501.5">paper.aux</text>
        <rect x="226" y="482" width="104" height="30" rx="7" class="ob-v-surface ob-v-stroke"/>
        <text x="240" y="501.5">paper.log</text>
        <rect x="340" y="482" width="100" height="30" rx="7" class="ob-v-surface ob-v-stroke"/>
        <text x="354" y="501.5">paper.bbl</text>
      </g>
    </g>

    <!-- Animated flow path: Local cache -> Atomic Publish -> Clean Sync PDF -->
    <path d="M470 444 C560 444, 560 315, 650 315" fill="none" class="ob-v-accent-stroke ob-anim-dash" stroke-width="2" stroke-dasharray="6 5"/>
    <path d="M650 266 C560 266, 560 266, 470 266" fill="none" class="ob-v-add-stroke ob-anim-dash-rev" stroke-width="2" stroke-dasharray="6 5"/>

    <!-- Right Card: Atomic Publish Gate & Verified Preview -->
    <g class="ob-svg-win">
      <rect x="650" y="138" width="388" height="354" rx="16" class="ob-v-surface ob-v-stroke"/>
      <rect x="684" y="172" width="320" height="196" rx="8" class="ob-v-paper ob-v-paper-stroke"/>
      <text x="712" y="214" font-family="${SERIF}" font-size="15.5" font-weight="700" class="ob-v-paper-ink">paper.pdf</text>
      <rect x="712" y="232" width="248" height="5" rx="2.5" fill="rgba(15,23,42,0.12)"/>
      <rect x="712" y="248" width="218" height="5" rx="2.5" fill="rgba(15,23,42,0.10)"/>
      <text x="844" y="294" font-family="${SERIF}" font-size="14.5" font-style="italic" class="ob-v-paper-ink" text-anchor="middle">‖θ̂ₙ − θ⋆‖₂ ≤ C n⁻¹/²</text>
      <rect x="712" y="322" width="256" height="5" rx="2.5" fill="rgba(15,23,42,0.11)"/>
      <rect x="712" y="338" width="184" height="5" rx="2.5" fill="rgba(15,23,42,0.09)"/>

      <!-- Publish Action & Atomic Status -->
      <rect x="684" y="394" width="152" height="36" rx="9" class="ob-v-accent-fill ob-anim-pulse-soft"/>
      <text x="760" y="417" font-family="${SANS}" font-size="13" font-weight="550" fill="#ffffff" text-anchor="middle">${txt(lang, 'obScene.syncPublishBtn')}</text>

      <text x="684" y="460" font-family="${SANS}" font-size="12.2" class="ob-v-add-ink">${txt(lang, 'obScene.syncStatus')}</text>
      <text x="1004" y="460" font-family="${MONO}" font-size="11.5" class="ob-v-muted" text-anchor="end">SHA-256</text>
    </g>
  </svg>`;
}

function renderTablesScene(lang: Lang): string {
  return `<svg class="ob-svg-scene ob-scene-tables" viewBox="0 0 1120 630" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${txt(lang, 'obScene.tabAria')}">
    <!-- Top Visual Booktabs Grid Card -->
    <g class="ob-svg-win">
      <rect x="96" y="54" width="928" height="278" rx="15" class="ob-v-surface ob-v-stroke"/>
      <text x="128" y="92" font-family="${SANS}" font-size="14" font-weight="600" class="ob-v-ink">${txt(lang, 'obScene.tabTitle')}</text>
      <text x="992" y="92" font-family="${MONO}" font-size="12" class="ob-v-muted" text-anchor="end">l · S · S</text>
      <line x1="128" y1="110" x2="992" y2="110" class="ob-v-hairline"/>

      <!-- Visual Spreadsheet Grid -->
      <g transform="translate(128, 128)">
        <!-- Header row -->
        <rect x="0" y="0" width="864" height="44" rx="7" class="ob-v-chrome"/>
        <text x="22" y="27" font-family="${SANS}" font-size="13" font-weight="600" class="ob-v-ink">${txt(lang, 'obScene.tabColMethod')}</text>
        <text x="362" y="27" font-family="${SANS}" font-size="13" font-weight="600" class="ob-v-ink">${txt(lang, 'obScene.tabColAcc')}</text>
        <text x="646" y="27" font-family="${SANS}" font-size="13" font-weight="600" class="ob-v-ink">${txt(lang, 'obScene.tabColTime')}</text>

        <!-- Row 1 -->
        <line x1="0" y1="48" x2="864" y2="48" class="ob-v-hairline"/>
        <text x="22" y="82" font-family="${SANS}" font-size="13.5" class="ob-v-ink2">${txt(lang, 'obScene.tabRowBase')}</text>
        <text x="362" y="82" font-family="${MONO}" font-size="13.5" class="ob-v-ink2">91.4</text>
        <text x="646" y="82" font-family="${MONO}" font-size="13.5" class="ob-v-ink2">2.1</text>

        <!-- Row 2 -->
        <line x1="0" y1="104" x2="864" y2="104" class="ob-v-hairline"/>
        <text x="22" y="138" font-family="${SANS}" font-size="13.5" font-weight="600" class="ob-v-ink">${txt(lang, 'obScene.tabRowOurs')}</text>
        <text x="362" y="138" font-family="${MONO}" font-size="13.5" font-weight="600" class="ob-v-ink">95.8</text>
        <text x="646" y="138" font-family="${MONO}" font-size="13.5" font-weight="600" class="ob-v-ink">1.4</text>

        <!-- Animated active cell focus rectangle -->
        <rect x="336" y="110" width="248" height="44" rx="7" class="ob-v-sync-band ob-v-accent-stroke ob-anim-table-cell" stroke-width="1.8"/>
      </g>
    </g>

    <!-- Bottom Live Generated LaTeX Source Card -->
    <g class="ob-svg-win">
      <rect x="96" y="356" width="928" height="220" rx="15" class="ob-v-chrome ob-v-stroke"/>
      <text x="128" y="390" font-family="${SANS}" font-size="12.5" font-weight="550" class="ob-v-muted">${txt(lang, 'obScene.tabCodeCap')}</text>
      <line x1="128" y1="404" x2="992" y2="404" class="ob-v-hairline"/>

      <g font-family="${MONO}" font-size="13.4">
        <text x="128" y="434"><tspan class="ob-v-accent">\\begin</tspan><tspan class="ob-v-ink">{tabular}{lSS}</tspan></text>
        <text x="128" y="460"><tspan class="ob-v-accent">  \\toprule</tspan></text>
        <text x="128" y="486" class="ob-v-ink2">  ${txt(lang, 'obScene.tabColMethod')} &amp; {${txt(lang, 'obScene.tabColAcc')}} &amp; {${txt(lang, 'obScene.tabColTime')}} \\\\</text>
        <text x="128" y="512"><tspan class="ob-v-accent">  \\midrule</tspan></text>
        <rect x="316" y="520" width="96" height="24" rx="4" class="ob-v-sync-band ob-anim-table-token"/>
        <text x="128" y="538" class="ob-v-ink">  ${txt(lang, 'obScene.tabRowOurs')} &amp; <tspan class="ob-v-accent" font-weight="600">95.8</tspan> &amp; 1.4 \\\\  <tspan class="ob-v-accent">\\bottomrule</tspan></text>
      </g>
    </g>
  </svg>`;
}

function renderBeamerScene(lang: Lang): string {
  return `<svg class="ob-svg-scene ob-scene-beamer" viewBox="0 0 1120 630" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${txt(lang, 'obScene.bmAria')}">
    <!-- Dark Cosmos Studio Frame -->
    <rect x="64" y="52" width="992" height="526" rx="16" fill="#121724" stroke="rgba(255,255,255,0.10)" stroke-width="1"/>
    <line x1="64" y1="96" x2="1056" y2="96" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
    <line x1="296" y1="96" x2="296" y2="578" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>

    <text x="92" y="79" font-family="${MONO}" font-size="13" fill="#e2e8f0">${txt(lang, 'obScene.bmDeck')}</text>
    <text x="1028" y="79" font-family="${MONO}" font-size="12" fill="#94a3b8" text-anchor="end">Beamer</text>

    <!-- Left Thumbnail Rail -->
    <g transform="translate(86, 118)">
      <!-- Slide 1 -->
      <rect x="0" y="0" width="188" height="106" rx="8" fill="#1a2234" stroke="rgba(255,255,255,0.09)" stroke-width="1"/>
      <rect x="18" y="34" width="112" height="7" rx="3.5" fill="rgba(226,232,240,0.45)"/>
      <rect x="18" y="50" width="76" height="5" rx="2.5" fill="rgba(148,163,184,0.32)"/>
      <text x="12" y="94" font-family="${SANS}" font-size="11" fill="#94a3b8">${txt(lang, 'obScene.bmSlide1')}</text>

      <!-- Slide 2 -->
      <rect x="0" y="124" width="188" height="106" rx="8" fill="#1a2234" stroke="rgba(255,255,255,0.09)" stroke-width="1"/>
      <rect x="18" y="148" width="94" height="6" rx="3" fill="rgba(226,232,240,0.40)"/>
      <rect x="18" y="166" width="140" height="4.5" rx="2" fill="rgba(148,163,184,0.28)"/>
      <rect x="18" y="178" width="118" height="4.5" rx="2" fill="rgba(148,163,184,0.28)"/>
      <text x="12" y="218" font-family="${SANS}" font-size="11" fill="#94a3b8">${txt(lang, 'obScene.bmSlide2')}</text>

      <!-- Active Slide 3 -->
      <rect x="0" y="248" width="188" height="106" rx="8" fill="#ffffff" stroke="#60a5fa" stroke-width="2"/>
      <rect x="16" y="268" width="116" height="6.5" rx="3" fill="#0f172a"/>
      <rect x="16" y="286" width="144" height="24" rx="4" fill="rgba(37,99,235,0.10)"/>
      <rect x="16" y="286" width="2.5" height="24" rx="1" fill="#2563eb"/>
      <text x="12" y="342" font-family="${SANS}" font-size="11" font-weight="600" fill="#1e293b">${txt(lang, 'obScene.bmSlide3')}</text>
    </g>

    <!-- Right Active 16:9 Slide Canvas -->
    <rect x="334" y="124" width="684" height="384" rx="10" fill="#ffffff"/>
    <text x="378" y="182" font-family="${SANS}" font-size="23" font-weight="650" fill="#0f172a">${txt(lang, 'obScene.bmMainTitle')}</text>
    <line x1="378" y1="202" x2="974" y2="202" stroke="rgba(15,23,42,0.10)" stroke-width="1"/>

    <!-- Step 1 Overlay Item -->
    <g class="ob-anim-beamer-s1">
      <circle cx="386" cy="244" r="3.5" fill="#2563eb"/>
      <text x="404" y="249" font-family="${SANS}" font-size="15.5" fill="#1e293b">${txt(lang, 'obScene.bmPoint1')}</text>
    </g>

    <!-- Step 2 Overlay Item + Formula Block -->
    <g class="ob-anim-beamer-s2">
      <circle cx="386" cy="288" r="3.5" fill="#2563eb"/>
      <text x="404" y="293" font-family="${SANS}" font-size="15.5" fill="#1e293b">${txt(lang, 'obScene.bmPoint2')}</text>

      <rect x="378" y="326" width="596" height="96" rx="8" fill="#f8fafc" stroke="rgba(15,23,42,0.08)" stroke-width="1"/>
      <rect x="378" y="326" width="3.5" height="96" rx="1.5" fill="#2563eb"/>
      <text x="676" y="382" font-family="${SERIF}" font-size="22" font-style="italic" fill="#0f172a" text-anchor="middle">|λ₂(B)| ≤ √ρ(B) + Oₚ(n⁻¹/³)</text>
    </g>

    <text x="974" y="484" font-family="${MONO}" font-size="12" fill="#94a3b8" text-anchor="end">3 / 12</text>

    <!-- Speaker Notes Subtle Footer Bar -->
    <text x="334" y="546" font-family="${SANS}" font-size="12.5" fill="#94a3b8">${txt(lang, 'obScene.bmNotes')}</text>
  </svg>`;
}

function renderFocusScene(lang: Lang): string {
  return `<svg class="ob-svg-scene ob-scene-focus" viewBox="0 0 1120 630" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${txt(lang, 'obScene.fcAria')}">
    <!-- Full-bleed #fcfaf6 Warm Archival Focus Paper -->
    <rect x="0" y="0" width="1120" height="630" fill="#fcfaf6"/>

    <!-- Whisper-quiet Focus Island pill at top-center -->
    <g class="ob-anim-focus-pill">
      <rect x="470" y="36" width="180" height="30" rx="15" fill="rgba(255,255,255,0.88)" stroke="rgba(120,90,50,0.14)" stroke-width="1"/>
      <circle cx="492" cy="51" r="3.5" fill="#9a5b25"/>
      <text x="566" y="55.5" font-family="${SANS}" font-size="12" font-weight="500" fill="#574b3d" text-anchor="middle">${txt(lang, 'obScene.fcPill')}</text>
    </g>

    <!-- Dimmed Preceding Paragraph (Spotlight Softened) -->
    <g class="ob-anim-focus-dim" opacity="0.32">
      <text x="220" y="142" font-family="${MONO}" font-size="14.5" fill="#443c32">\\section{${txt(lang, 'obScene.fcSec')}}</text>
      <text x="220" y="176" font-family="${SANS}" font-size="14" fill="#443c32">${txt(lang, 'obScene.fcDimTop')}</text>
      <rect x="220" y="196" width="520" height="5" rx="2.5" fill="rgba(68,60,50,0.22)"/>
    </g>

    <!-- Active Spotlight Paragraph (Crisp High-Contrast Ink) -->
    <g>
      <rect x="196" y="236" width="728" height="176" rx="12" fill="rgba(154,91,37,0.045)" stroke="rgba(154,91,37,0.16)" stroke-width="1"/>
      <rect x="196" y="256" width="3" height="136" rx="1.5" fill="#9a5b25"/>
      <text x="224" y="276" font-family="${MONO}" font-size="14.5" fill="#9a5b25">\\begin{theorem}<tspan fill="#231e18">[${txt(lang, 'obScene.fcActiveTitle')}]</tspan></text>
      <text x="224" y="314" font-family="${SANS}" font-size="14.5" fill="#231e18">${txt(lang, 'obScene.fcActiveLine')}</text>
      <text x="242" y="352" font-family="${MONO}" font-size="14.8" fill="#231e18">$|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + O_{\\mathbb{P}}(n^{-1/3}).$</text>
      <text x="224" y="390" font-family="${MONO}" font-size="14.5" fill="#9a5b25">\\end{theorem}</text>
      <rect x="698" y="336" width="2" height="20" rx="1" fill="#9a5b25" class="ob-anim-caret"/>
    </g>

    <!-- Dimmed Trailing Paragraph -->
    <g class="ob-anim-focus-dim" opacity="0.32">
      <text x="220" y="464" font-family="${SANS}" font-size="14" fill="#443c32">${txt(lang, 'obScene.fcDimBot')}</text>
      <rect x="220" y="486" width="460" height="5" rx="2.5" fill="rgba(68,60,50,0.22)"/>
      <rect x="220" y="502" width="380" height="5" rx="2.5" fill="rgba(68,60,50,0.18)"/>
    </g>

    <!-- Subtle Bottom Caption -->
    <text x="560" y="582" font-family="${SANS}" font-size="12.5" fill="#8b7d6b" text-anchor="middle">${txt(lang, 'obScene.fcExtHint')}</text>
  </svg>`;
}

export function renderOnboardingSceneSvg(sceneId: OnboardingSceneId, lang: Lang): string {
  switch (sceneId) {
    case 'workspace': return renderWorkspaceScene(lang);
    case 'ai': return renderAiScene(lang);
    case 'sync': return renderSyncScene(lang);
    case 'tables': return renderTablesScene(lang);
    case 'beamer': return renderBeamerScene(lang);
    case 'focus': return renderFocusScene(lang);
  }
}
