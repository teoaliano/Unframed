// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "UnframedKit",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [
        .library(name: "UnframedKit", targets: ["UnframedKit"]),
        .library(name: "UnframedUI", targets: ["UnframedUI"]),
    ],
    targets: [
        .target(name: "UnframedKit"),
        .target(name: "UnframedUI", dependencies: ["UnframedKit"]),
        .testTarget(name: "UnframedKitTests", dependencies: ["UnframedKit"], resources: [.copy("../../Examples")]),
    ]
)
