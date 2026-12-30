// swift-tools-version: 5.9
import PackageDescription

// VideoLAN's MobileVLCKit as a local package. `npm run ios:vlc` puts the framework here.
let package = Package(
    name: "VLC",
    platforms: [.iOS(.v15)],
    products: [.library(name: "VLC", targets: ["MobileVLCKit"])],
    targets: [.binaryTarget(name: "MobileVLCKit", path: "MobileVLCKit.xcframework")]
)
