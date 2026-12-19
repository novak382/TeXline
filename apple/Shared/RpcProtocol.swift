import Foundation
import CoreFoundation

/// Dynamic Sendable JSON tree matching TeXline's cross-platform RPC contract.
public enum JSONValue: Sendable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(fromAny raw: Any?) {
        guard let raw else { self = .null; return }
        switch raw {
        case is NSNull:
            self = .null
        case let v as JSONValue:
            self = v
        // NSNumber(0/1) also casts to Bool. Preserve numeric request IDs and page numbers.
        case let n as NSNumber:
            if CFGetTypeID(n) == CFBooleanGetTypeID() {
                self = .bool(n.boolValue)
            } else {
                self = .number(n.doubleValue)
            }
        case let s as String:
            self = .string(s)
        case let arr as [Any]:
            self = .array(arr.map { JSONValue(fromAny: $0) })
        case let dict as [String: Any]:
            var out: [String: JSONValue] = [:]
            out.reserveCapacity(dict.count)
            for (k, v) in dict { out[k] = JSONValue(fromAny: v) }
            self = .object(out)
        default:
            self = .string(String(describing: raw))
        }
    }

    public func toAny() -> Any {
        switch self {
        case .null: return NSNull()
        case .bool(let b): return b
        case .number(let n): return n.isFinite ? n : 0
        case .string(let s): return s
        case .array(let a): return a.map { $0.toAny() }
        case .object(let o):
            var out: [String: Any] = [:]
            out.reserveCapacity(o.count)
            for (k, v) in o { out[k] = v.toAny() }
            return out
        }
    }

    public func toJSONString() -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: toAny(), options: [.fragmentsAllowed]),
              let str = String(data: data, encoding: .utf8) else {
            return "null"
        }
        return str
    }

    public static func parse(data: Data) -> JSONValue? {
        guard let obj = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            return nil
        }
        return JSONValue(fromAny: obj)
    }

    public static func parse(string: String) -> JSONValue? {
        guard let data = string.data(using: .utf8) else { return nil }
        return parse(data: data)
    }

    public var objectValue: [String: JSONValue]? {
        if case .object(let o) = self { return o }
        return nil
    }

    public var arrayValue: [JSONValue]? {
        if case .array(let a) = self { return a }
        return nil
    }

    public var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    public var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    public var doubleValue: Double? {
        if case .number(let n) = self { return n }
        return nil
    }

    public var intValue: Int? {
        if case .number(let n) = self, n.isFinite { return Int(exactly: n) }
        return nil
    }

    public subscript(key: String) -> JSONValue? {
        objectValue?[key]
    }
}

public extension Dictionary where Key == String, Value == JSONValue {
    func string(_ key: String, default def: String = "") -> String {
        self[key]?.stringValue ?? def
    }

    func int(_ key: String, default def: Int = 0) -> Int {
        self[key]?.intValue ?? def
    }

    func double(_ key: String, default def: Double = 0) -> Double {
        self[key]?.doubleValue ?? def
    }

    func bool(_ key: String, default def: Bool = false) -> Bool {
        self[key]?.boolValue ?? def
    }

    func object(_ key: String) -> [String: JSONValue]? {
        self[key]?.objectValue
    }

    func stringArray(_ key: String) -> [String] {
        self[key]?.arrayValue?.compactMap(\.stringValue) ?? []
    }
}

public struct RpcRequest: Sendable {
    public let id: Int
    public let method: String
    public let params: [String: JSONValue]
}

public enum RpcError: Error, LocalizedError, Sendable {
    case invalidParams(String)
    case unsupported(String)
    case runtime(String)

    public var errorDescription: String? {
        switch self {
        case .invalidParams(let msg): return msg
        case .unsupported(let msg): return msg
        case .runtime(let msg): return msg
        }
    }
}

public func rpcOk(_ extra: [String: JSONValue] = [:]) -> JSONValue {
    var out = extra
    if out["ok"] == nil { out["ok"] = .bool(true) }
    return .object(out)
}

public enum TexPreviewRPC: String, Sendable {
    case prepare = "tex.preview.prepare"
    case request = "tex.preview.request"
    case cancel = "tex.preview.cancel"
    case release = "tex.preview.release"
    case ready = "tex.preview.ready"
    case done = "tex.preview.done"
}
