// Auto-generated from package.json by tools/sync_version.py — DO NOT EDIT MANUALLY.
import Foundation

enum TeXlineVersion {
    static let fallback = "2.1.0"
    static var current: String {
        if let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String, !v.isEmpty {
            return v
        }
        return fallback
    }
}
