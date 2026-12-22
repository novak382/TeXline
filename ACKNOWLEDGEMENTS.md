# Third-party software and materials

Each third-party work retains its own license. The [dependency lockfile](package-lock.json) pins npm versions. The [bundled notices](apple/Shared/ThirdPartyNotices.txt) include the copyright notices and terms for the shared editor.

| Component | Use and notices |
| --- | --- |
| [CodeMirror](https://codemirror.net/) and Lezer | Editing, syntax and language support. MIT. |
| [KaTeX](https://katex.org/) | Formula rendering. MIT. |
| [PDF.js](https://github.com/mozilla/pdf.js) | PDF display. Apache-2.0. See also the [CMaps](public/pdfjs/cmaps/LICENSE), [Foxit](public/pdfjs/standard_fonts/LICENSE_FOXIT) and [Liberation](public/pdfjs/standard_fonts/LICENSE_LIBERATION) notices. |
| [Geist and Geist Mono](https://github.com/vercel/geist-font) | UI and code fonts. [SIL OFL 1.1](public/fonts/OFL.txt). |
| [QR Code Generator](https://github.com/kazuhikoarase/qrcode-generator) | Pairing. [MIT](public/qrcode-license.txt). |
| [WebView2 SDK](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4370.26) | Windows host headers and loader, restored separately. [Microsoft notice](docs/licenses/WebView2.txt). The installed WebView2 Runtime has its own terms. |

The [onboarding credits](docs/onboarding-sources.md) and [source records](docs/onboarding-sources.json) identify third-party illustrations, research data and examples. See the [website credits](website/media.html) for demonstration materials. The sample papers illustrate the interface. They are not research claims.

The [project marks](TRADEMARK.md) are handled separately. TeX installations, Apple SDKs, compilers and signing identities are supplied by the builder.
