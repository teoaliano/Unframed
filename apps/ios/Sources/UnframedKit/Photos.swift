import Foundation
import ImageIO
import UniformTypeIdentifiers

public let attachmentLimitBytes = 10 * 1024 * 1024

public struct PreparedPhoto: Equatable, Sendable {
    public let name: String
    public let mimeType: String
    public let data: Data
}

public enum PhotoError: Error, Equatable {
    case unreadable
}

public func preparePhoto(_ data: Data, name: String, limit: Int = attachmentLimitBytes) throws -> PreparedPhoto {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil), let type = CGImageSourceGetType(source) as String? else { throw PhotoError.unreadable }
    let isJPEG = type == UTType.jpeg.identifier
    let isPNG = type == UTType.png.identifier
    if (isJPEG || isPNG) && data.count <= limit {
        return PreparedPhoto(name: name, mimeType: isJPEG ? "image/jpeg" : "image/png", data: data)
    }
    let base = (name as NSString).deletingPathExtension
    let jpegName = "\(base.isEmpty ? "photo" : base).jpg"
    let width = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])?[kCGImagePropertyPixelWidth] as? Int ?? 4096
    let height = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])?[kCGImagePropertyPixelHeight] as? Int ?? 4096
    var side = max(width, height)
    var quality = 0.9
    for _ in 0..<12 {
        let encoded = try encodeJPEG(source, maxSide: side, quality: quality)
        if encoded.count <= limit { return PreparedPhoto(name: jpegName, mimeType: "image/jpeg", data: encoded) }
        if quality > 0.6 { quality -= 0.15 } else { side = Int(Double(side) * 0.75) }
    }
    throw PhotoError.unreadable
}

private func encodeJPEG(_ source: CGImageSource, maxSide: Int, quality: Double) throws -> Data {
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxSide,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { throw PhotoError.unreadable }
    let output = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { throw PhotoError.unreadable }
    CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw PhotoError.unreadable }
    return output as Data
}
