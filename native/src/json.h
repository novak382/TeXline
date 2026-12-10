#pragma once
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <vector>

namespace texline {

inline std::wstring utf8ToWide(const std::string& s) {
    if (s.empty()) return {};
    int len = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    if (len <= 0) return {};
    std::wstring w(len, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), len);
    return w;
}

inline std::string wideToUtf8(const std::wstring& w) {
    if (w.empty()) return {};
    int len = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    if (len <= 0) return {};
    std::string s(len, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), s.data(), len, nullptr, nullptr);
    return s;
}

struct Json {
    enum Type { Null, Bool, Number, String, Array, Object } type = Null;
    bool b = false;
    double num = 0.0;
    std::string str;
    std::vector<Json> arr;
    std::map<std::string, Json> obj;

    Json() = default;
    Json(std::nullptr_t) : type(Null) {}
    Json(bool v) : type(Bool), b(v) {}
    Json(int v) : type(Number), num((double)v) {}
    Json(int64_t v) : type(Number), num((double)v) {}
    Json(double v) : type(Number), num(v) {}
    Json(const char* v) : type(String), str(v ? v : "") {}
    Json(std::string v) : type(String), str(std::move(v)) {}

    static Json array() { Json j; j.type = Array; return j; }
    static Json object() { Json j; j.type = Object; return j; }

    Json& operator[](const std::string& key) {
        if (type != Object) { type = Object; obj.clear(); }
        return obj[key];
    }
    const Json* get(const std::string& key) const {
        if (type != Object) return nullptr;
        auto it = obj.find(key);
        return it == obj.end() ? nullptr : &it->second;
    }
    std::string asString(const std::string& def = "") const { return type == String ? str : def; }
    double asNumber(double def = 0.0) const { return type == Number ? num : def; }
    int asInt(int def = 0) const { return type == Number ? (int)num : def; }
    bool asBool(bool def = false) const { return type == Bool ? b : def; }
    void push(Json v) { if (type != Array) { type = Array; arr.clear(); } arr.push_back(std::move(v)); }

    static std::string escapeString(const std::string& s) {
        std::string out = "\"";
        out.reserve(s.size() + 8);
        for (unsigned char c : s) {
            switch (c) {
                case '"': out += "\\\""; break;
                case '\\': out += "\\\\"; break;
                case '\b': out += "\\b"; break;
                case '\f': out += "\\f"; break;
                case '\n': out += "\\n"; break;
                case '\r': out += "\\r"; break;
                case '\t': out += "\\t"; break;
                default:
                    if (c < 0x20) { char buf[8]; std::snprintf(buf, sizeof(buf), "\\u%04x", (unsigned)c); out += buf; }
                    else out.push_back((char)c);
            }
        }
        out.push_back('"');
        return out;
    }

    std::string dump() const {
        if (type == Null) return "null";
        if (type == Bool) return b ? "true" : "false";
        if (type == Number) {
            if (!std::isfinite(num)) return "0";
            double ip = 0.0;
            if (std::modf(num, &ip) == 0.0 && std::fabs(num) < 9e15) return std::to_string((int64_t)num);
            char buf[64]; std::snprintf(buf, sizeof(buf), "%.10g", num); return buf;
        }
        if (type == String) return escapeString(str);
        if (type == Array) {
            std::string out = "[";
            for (size_t i = 0; i < arr.size(); ++i) { if (i) out.push_back(','); out += arr[i].dump(); }
            return out + "]";
        }
        std::string out = "{";
        bool first = true;
        for (const auto& kv : obj) {
            if (!first) out.push_back(',');
            first = false;
            out += escapeString(kv.first) + ":" + kv.second.dump();
        }
        return out + "}";
    }

    struct Parser {
        const std::string& s;
        size_t pos = 0;

        void skipWs() { while (pos < s.size() && (s[pos] == ' ' || s[pos] == '\t' || s[pos] == '\r' || s[pos] == '\n')) ++pos; }

        static void appendUtf8(std::string& out, uint32_t cp) {
            if (cp <= 0x7F) out.push_back((char)cp);
            else if (cp <= 0x7FF) { out.push_back((char)(0xC0 | (cp >> 6))); out.push_back((char)(0x80 | (cp & 0x3F))); }
            else if (cp <= 0xFFFF) { out.push_back((char)(0xE0 | (cp >> 12))); out.push_back((char)(0x80 | ((cp >> 6) & 0x3F))); out.push_back((char)(0x80 | (cp & 0x3F))); }
            else { out.push_back((char)(0xF0 | (cp >> 18))); out.push_back((char)(0x80 | ((cp >> 12) & 0x3F))); out.push_back((char)(0x80 | ((cp >> 6) & 0x3F))); out.push_back((char)(0x80 | (cp & 0x3F))); }
        }

        bool parseHex4(uint32_t& out) {
            if (pos + 4 > s.size()) return false;
            out = 0;
            for (int i = 0; i < 4; ++i) {
                char c = s[pos++]; out <<= 4;
                if (c >= '0' && c <= '9') out |= (uint32_t)(c - '0');
                else if (c >= 'a' && c <= 'f') out |= (uint32_t)(c - 'a' + 10);
                else if (c >= 'A' && c <= 'F') out |= (uint32_t)(c - 'A' + 10);
                else return false;
            }
            return true;
        }

        bool parseString(std::string& out) {
            if (pos >= s.size() || s[pos] != '"') return false;
            ++pos; out.clear();
            while (pos < s.size()) {
                char c = s[pos++];
                if (c == '"') return true;
                if (c != '\\') { out.push_back(c); continue; }
                if (pos >= s.size()) return false;
                char e = s[pos++];
                switch (e) {
                    case '"': case '\\': case '/': out.push_back(e); break;
                    case 'b': out.push_back('\b'); break; case 'f': out.push_back('\f'); break;
                    case 'n': out.push_back('\n'); break; case 'r': out.push_back('\r'); break;
                    case 't': out.push_back('\t'); break;
                    case 'u': {
                        uint32_t cp = 0;
                        if (!parseHex4(cp)) return false;
                        if (cp >= 0xD800 && cp <= 0xDBFF && pos + 6 <= s.size() && s[pos] == '\\' && s[pos + 1] == 'u') {
                            pos += 2; uint32_t low = 0;
                            if (!parseHex4(low)) return false;
                            if (low >= 0xDC00 && low <= 0xDFFF) cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                        }
                        appendUtf8(out, cp);
                        break;
                    }
                    default: out.push_back(e); break;
                }
            }
            return false;
        }

        bool parseValue(Json& out) {
            skipWs();
            if (pos >= s.size()) return false;
            char c = s[pos];
            if (c == '"') { out = Json(); out.type = String; return parseString(out.str); }
            if (c == '{') {
                ++pos; out = Json::object(); skipWs();
                if (pos < s.size() && s[pos] == '}') { ++pos; return true; }
                while (pos < s.size()) {
                    skipWs(); std::string key; Json val;
                    if (!parseString(key)) return false;
                    skipWs(); if (pos >= s.size() || s[pos] != ':') return false;
                    ++pos; if (!parseValue(val)) return false;
                    out.obj[std::move(key)] = std::move(val);
                    skipWs();
                    if (pos < s.size() && s[pos] == ',') { ++pos; continue; }
                    if (pos < s.size() && s[pos] == '}') { ++pos; return true; }
                    return false;
                }
                return false;
            }
            if (c == '[') {
                ++pos; out = Json::array(); skipWs();
                if (pos < s.size() && s[pos] == ']') { ++pos; return true; }
                while (pos < s.size()) {
                    Json val; if (!parseValue(val)) return false;
                    out.arr.push_back(std::move(val));
                    skipWs();
                    if (pos < s.size() && s[pos] == ',') { ++pos; continue; }
                    if (pos < s.size() && s[pos] == ']') { ++pos; return true; }
                    return false;
                }
                return false;
            }
            if (s.compare(pos, 4, "true") == 0) { pos += 4; out = Json(true); return true; }
            if (s.compare(pos, 5, "false") == 0) { pos += 5; out = Json(false); return true; }
            if (s.compare(pos, 4, "null") == 0) { pos += 4; out = Json(nullptr); return true; }
            if (c == '-' || (c >= '0' && c <= '9')) {
                size_t start = pos;
                if (s[pos] == '-') ++pos;
                while (pos < s.size() && s[pos] >= '0' && s[pos] <= '9') ++pos;
                if (pos < s.size() && s[pos] == '.') { ++pos; while (pos < s.size() && s[pos] >= '0' && s[pos] <= '9') ++pos; }
                if (pos < s.size() && (s[pos] == 'e' || s[pos] == 'E')) {
                    ++pos; if (pos < s.size() && (s[pos] == '+' || s[pos] == '-')) ++pos;
                    while (pos < s.size() && s[pos] >= '0' && s[pos] <= '9') ++pos;
                }
                out = Json(std::strtod(s.c_str() + start, nullptr));
                return true;
            }
            return false;
        }
    };

    static bool parse(const std::string& s, Json& out) { Parser p{s, 0}; return p.parseValue(out); }
};

} // namespace texline
