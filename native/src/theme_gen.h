#pragma once
// Auto-generated from src/ui/themes.json by tools/sync_themes.py — DO NOT EDIT MANUALLY.
#include <windows.h>
#include <string>

constexpr COLORREF TEXLINE_DEFAULT_CAPTION_COLOR = RGB(247, 248, 250);

inline bool resolveThemePaletteChrome(const std::string& paletteId, bool& outDark, COLORREF& outCaption) {
    if (paletteId == "light-classic") { outDark = false; outCaption = RGB(247, 248, 250); return true; }
    else if (paletteId == "paper-sepia") { outDark = false; outCaption = RGB(247, 243, 234); return true; }
    else if (paletteId == "dark-obsidian") { outDark = true; outCaption = RGB(17, 19, 23); return true; }
    else if (paletteId == "nord-frost") { outDark = true; outCaption = RGB(27, 33, 44); return true; }
    else if (paletteId == "slate-ink") { outDark = true; outCaption = RGB(20, 25, 35); return true; }
    else if (paletteId == "forest-night") { outDark = true; outCaption = RGB(18, 25, 23); return true; }
    outDark = false; outCaption = TEXLINE_DEFAULT_CAPTION_COLOR; return false;
}
