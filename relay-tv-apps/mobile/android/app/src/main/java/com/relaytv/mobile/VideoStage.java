package com.relaytv.mobile;

import android.content.Context;
import android.graphics.Color;
import android.view.SurfaceView;
import android.view.TextureView;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;

/**
 * The picture behind the (then transparent) page: a box placed exactly where the page has its hole, turned
 * with it, clipping a surface sized for the chosen fit. Main thread only.
 */
final class VideoStage {
    /** Where the page shows the picture, in page pixels: centre, size before turning, degrees, fit and zoom. */
    static final class Place {
        final double x, y, width, height, turn, zoom, pageWidth;
        final String fit;
        Place(double x, double y, double width, double height, double turn, double zoom, double pageWidth, String fit) {
            this.x = x; this.y = y; this.width = width; this.height = height; this.turn = turn; this.zoom = zoom; this.pageWidth = pageWidth; this.fit = fit;
        }
    }

    private final WebView web;
    private final FrameLayout backdrop, box;
    private final View surface;
    private Place place;
    private float aspect; // display width / height of the video, 0 until known

    VideoStage(Context context, WebView web, boolean television) {
        this.web = web;
        backdrop = new FrameLayout(context);
        backdrop.setBackgroundColor(Color.BLACK);
        box = new FrameLayout(context);
        box.setClipChildren(true);
        // A SurfaceView gives TVs HDR, 4K and exact frame timing, but cannot be turned with the page as a
        // phone's full screen needs.
        surface = television ? new SurfaceView(context) : new TextureView(context);
        box.addView(surface, new FrameLayout.LayoutParams(1, 1));
        backdrop.addView(box, new FrameLayout.LayoutParams(1, 1));
        ((ViewGroup) web.getParent()).addView(backdrop, 0, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.setBackgroundColor(Color.TRANSPARENT);
        backdrop.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> { if (r - l != or - ol || b - t != ob - ot) v.post(this::layout); });
    }

    View surface() { return surface; }
    void place(Place next) { place = next; layout(); }
    void aspect(float next) { aspect = next; layout(); }
    void keepAwake(boolean on) { backdrop.setKeepScreenOn(on); }

    void remove() {
        web.setBackgroundColor(Color.BLACK);
        ViewGroup parent = (ViewGroup) backdrop.getParent();
        if (parent != null) parent.removeView(backdrop);
    }

    private void layout() {
        if (place == null || place.pageWidth <= 0 || web.getWidth() == 0) return;
        double scale = web.getWidth() / place.pageWidth;
        int w = Math.max(1, (int) Math.round(place.width * scale)), h = Math.max(1, (int) Math.round(place.height * scale));
        size(box, w, h);
        box.setX((float) (web.getX() + place.x * scale - w / 2.0));
        box.setY((float) (web.getY() + place.y * scale - h / 2.0));
        box.setRotation((float) place.turn);
        int[] inner = fit(w, h, aspect, place.fit, place.zoom);
        size(surface, inner[0], inner[1]);
        surface.setX((w - inner[0]) / 2f);
        surface.setY((h - inner[1]) / 2f);
    }

    /** Size of the picture in a box: contain (whole picture), cover (no bars) or fill (stretched), then zoomed. */
    static int[] fit(int w, int h, float aspect, String fit, double zoom) {
        double pw = w, ph = h;
        if (aspect > 0 && !"fill".equals(fit)) {
            boolean wider = aspect > (double) w / h;
            if (wider == "cover".equals(fit)) pw = h * (double) aspect; else ph = w / (double) aspect;
        }
        return new int[] { Math.max(1, (int) Math.round(pw * zoom)), Math.max(1, (int) Math.round(ph * zoom)) };
    }

    private static void size(View view, int w, int h) {
        ViewGroup.LayoutParams p = view.getLayoutParams();
        if (p.width == w && p.height == h) return;
        p.width = w; p.height = h;
        view.setLayoutParams(p);
    }
}
