import UIKit
import WebKit

/// The picture behind the (then transparent) page: a box placed exactly where the page has its hole, turned
/// with it, clipping a surface sized for the chosen fit. The iPhone twin of Android's VideoStage.
final class VideoStage {
    /// Where the page shows the picture, in page points: centre, size before turning, degrees, fit and zoom.
    struct Place { var center = CGPoint.zero, size = CGSize.zero, turn = 0.0, zoom = 1.0, fit = "contain" }

    let surface = UIView()
    private let backdrop = UIView(), box = UIView()
    private weak var web: WKWebView?
    private let pageColor: UIColor?
    private var place = Place()
    var aspect: CGFloat = 0 { didSet { if aspect != oldValue { layout() } } } // width / height, 0 until known
    var onResize: ((CGSize) -> Void)?

    init(behind web: WKWebView) {
        self.web = web
        pageColor = web.backgroundColor
        backdrop.backgroundColor = .black
        backdrop.isUserInteractionEnabled = false
        box.clipsToBounds = true
        box.addSubview(surface)
        backdrop.addSubview(box)
        // The page is the view controller's own view, so the picture goes inside it, under its content.
        backdrop.frame = web.bounds
        backdrop.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.insertSubview(backdrop, belowSubview: web.scrollView)
        setClear(true)
    }

    func move(to next: Place) { place = next; layout() }

    func remove() {
        backdrop.removeFromSuperview()
        setClear(false)
    }

    private func setClear(_ isClear: Bool) {
        // The page view paints its colour behind the content as well as in the scroll view.
        web?.isOpaque = !isClear
        web?.backgroundColor = isClear ? .clear : pageColor
        web?.scrollView.backgroundColor = isClear ? .clear : pageColor
    }

    private func layout() {
        guard place.size.width > 0, place.size.height > 0 else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        box.transform = .identity
        box.bounds = CGRect(origin: .zero, size: place.size)
        box.center = place.center
        box.transform = CGAffineTransform(rotationAngle: place.turn * .pi / 180)
        let size = Self.fit(place.size, aspect: aspect, fit: place.fit, zoom: place.zoom)
        surface.frame = CGRect(x: (place.size.width - size.width) / 2, y: (place.size.height - size.height) / 2, width: size.width, height: size.height)
        CATransaction.commit()
        onResize?(size)
    }

    var stretches: Bool { place.fit == "fill" }

    /// Size of the picture in a box: contain (whole picture), cover (no bars) or fill (stretched), then zoomed.
    static func fit(_ box: CGSize, aspect: CGFloat, fit: String, zoom: Double) -> CGSize {
        var size = box
        if aspect > 0, fit != "fill" {
            let isWider = aspect > box.width / box.height
            if isWider == (fit == "cover") { size.width = box.height * aspect } else { size.height = box.width / aspect }
        }
        return CGSize(width: size.width * zoom, height: size.height * zoom)
    }
}
