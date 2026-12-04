import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import UnframedKit

final class PhotoTests: XCTestCase {
    private func image(_ type: UTType, side: Int = 64) throws -> Data {
        let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        for x in stride(from: 0, to: side, by: 4) {
            context.setFillColor(CGColor(red: Double(x % 255) / 255, green: Double((x * 7) % 255) / 255, blue: 0.5, alpha: 1))
            context.fill(CGRect(x: x, y: 0, width: 4, height: side))
        }
        let output = NSMutableData()
        let destination = CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return output as Data
    }

    func testTurnsHeicIntoJpeg() throws {
        let prepared = try preparePhoto(try image(.heic), name: "IMG_0001.HEIC")
        XCTAssertEqual(prepared.mimeType, "image/jpeg")
        XCTAssertEqual(prepared.name, "IMG_0001.jpg")
        XCTAssertEqual(CGImageSourceGetType(CGImageSourceCreateWithData(prepared.data as CFData, nil)!) as String?, UTType.jpeg.identifier)
    }

    func testKeepsASmallJpegAsItIs() throws {
        let jpeg = try image(.jpeg)
        XCTAssertEqual(try preparePhoto(jpeg, name: "a.jpg").data, jpeg)
    }

    func testShrinksAPhotoOverTheLimit() throws {
        let png = try image(.png, side: 1024)
        let prepared = try preparePhoto(png, name: "big.png", limit: png.count / 4)
        XCTAssertLessThanOrEqual(prepared.data.count, png.count / 4)
        XCTAssertEqual(prepared.mimeType, "image/jpeg")
    }

    func testUploadsAPhotoForTheAgent() async throws {
        let engine = try TestEngine()
        defer { engine.stop() }
        let (client, _, _) = try await engine.pairedClient()
        let prepared = try preparePhoto(try image(.heic), name: "IMG_0002.HEIC")
        let ref = try await client.upload(name: prepared.name, mimeType: prepared.mimeType, data: prepared.data)
        XCTAssertEqual(ref.name, "IMG_0002.jpg")
        XCTAssertEqual(ref.kind, "image")
        await client.close()
    }
}
