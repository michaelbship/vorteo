import Darwin
import Foundation

enum UnixHTTPError: LocalizedError {
    case socketPathTooLong
    case connectFailed(Int32)
    case writeFailed(Int32)
    case readFailed(Int32)
    case invalidResponse
    case httpError(Int, String)

    var errorDescription: String? {
        switch self {
        case .socketPathTooLong:
            return "Control socket path exceeds Unix socket limit."
        case .connectFailed(let code):
            return "Worker control socket unavailable (\(String(cString: strerror(code))))."
        case .writeFailed(let code):
            return "Failed sending request to Worker (\(String(cString: strerror(code))))."
        case .readFailed(let code):
            return "Failed reading response from Worker (\(String(cString: strerror(code))))."
        case .invalidResponse:
            return "Invalid HTTP response from Worker control socket."
        case .httpError(let status, let msg):
            return "Worker error HTTP \(status): \(msg)"
        }
    }
}

/// Minimal POSIX AF_UNIX HTTP/1.1 client for talking to ~/.vorteo-node/control.sock (0600).
/// Uses zero network sockets and runs strictly within the local user's filesystem boundary.
struct UnixHTTPClient {
    let socketPath: String
    let timeoutSec: Int = 2

    func request(method: String, path: String, jsonBody: Data? = nil) throws -> Data {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw UnixHTTPError.connectFailed(errno)
        }
        defer { close(fd) }

        var tv = timeval(tv_sec: timeoutSec, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var noSigPipe: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(socketPath.utf8)
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path) - 1
        guard pathBytes.count <= maxLen else {
            throw UnixHTTPError.socketPathTooLong
        }
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: UInt8.self, capacity: maxLen + 1) { dst in
                for i in 0..<pathBytes.count {
                    dst[i] = pathBytes[i]
                }
                dst[pathBytes.count] = 0
            }
        }

        let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
        let rc = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                connect(fd, sa, addrLen)
            }
        }
        guard rc == 0 else {
            throw UnixHTTPError.connectFailed(errno)
        }

        var reqStr = "\(method) \(path) HTTP/1.1\r\nHost: unix\r\nConnection: close\r\n"
        if let body = jsonBody {
            reqStr += "Content-Type: application/json\r\nContent-Length: \(body.count)\r\n"
        }
        reqStr += "\r\n"

        var payload = Data(reqStr.utf8)
        if let body = jsonBody {
            payload.append(body)
        }

        try payload.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var sent = 0
            while sent < rawBuf.count {
                let n = Darwin.write(fd, base.advanced(by: sent), rawBuf.count - sent)
                if n < 0 {
                    if errno == EINTR { continue }
                    throw UnixHTTPError.writeFailed(errno)
                }
                sent += n
            }
        }

        var response = Data()
        var buf = [UInt8](repeating: 0, count: 16384)
        while true {
            let n = Darwin.read(fd, &buf, buf.count)
            if n < 0 {
                if errno == EINTR { continue }
                throw UnixHTTPError.readFailed(errno)
            }
            if n == 0 { break }
            response.append(buf, count: n)
        }

        let sep = Data("\r\n\r\n".utf8)
        guard let range = response.range(of: sep) else {
            throw UnixHTTPError.invalidResponse
        }
        let headerData = response.subdata(in: 0..<range.lowerBound)
        var bodyData = response.subdata(in: range.upperBound..<response.count)
        guard let headerText = String(data: headerData, encoding: .utf8) else {
            throw UnixHTTPError.invalidResponse
        }
        let headerLines = headerText.components(separatedBy: "\r\n")
        guard let statusLine = headerLines.first else {
            throw UnixHTTPError.invalidResponse
        }
        let parts = statusLine.split(separator: " ")
        guard parts.count >= 2, let statusCode = Int(parts[1]) else {
            throw UnixHTTPError.invalidResponse
        }

        let isChunked = headerLines.contains {
            $0.lowercased().hasPrefix("transfer-encoding:") && $0.lowercased().contains("chunked")
        }
        if isChunked {
            bodyData = decodeChunked(bodyData)
        }

        guard (200..<300).contains(statusCode) else {
            let msg = String(data: bodyData, encoding: .utf8) ?? ""
            throw UnixHTTPError.httpError(statusCode, msg)
        }
        return bodyData
    }

    private func decodeChunked(_ data: Data) -> Data {
        var out = Data()
        var cursor = 0
        let crlf = Data("\r\n".utf8)
        while cursor < data.count {
            guard let lineEnd = data.range(of: crlf, in: cursor..<data.count) else { break }
            let sizeStr = String(data: data.subdata(in: cursor..<lineEnd.lowerBound), encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? "0"
            let hexPart = sizeStr.split(separator: ";").first.map(String.init) ?? "0"
            guard let chunkSize = Int(hexPart, radix: 16), chunkSize > 0 else { break }
            let chunkStart = lineEnd.upperBound
            let chunkEnd = min(chunkStart + chunkSize, data.count)
            out.append(data.subdata(in: chunkStart..<chunkEnd))
            cursor = min(chunkEnd + 2, data.count)
        }
        return out
    }
}
