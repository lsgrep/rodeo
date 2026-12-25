// Render the public web mark at the exact pixel sizes used by the Mac and tray.
import AppKit

let mark = NSImage(contentsOfFile: CommandLine.arguments[1])!
let output = URL(fileURLWithPath: CommandLine.arguments[2])

func render(_ name: String, pixels: Int, appIcon: Bool = false) throws {
    let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0
    )!
    let size = CGFloat(pixels)
    let bounds = NSRect(x: 0, y: 0, width: size, height: size)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    NSColor.clear.setFill()
    bounds.fill(using: .copy)
    if appIcon {
        NSColor(srgbRed: 0.12, green: 0.12, blue: 0.115, alpha: 1).setFill()
        NSBezierPath(roundedRect: bounds.insetBy(dx: 100, dy: 100), xRadius: 182, yRadius: 182).fill()
    }
    let pad = size * (appIcon ? 0.21 : 0.08)
    mark.draw(in: bounds.insetBy(dx: pad, dy: pad))
    NSGraphicsContext.restoreGraphicsState()
    try bitmap.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(name))
}

try render("icon.png", pixels: 1024, appIcon: true)
try render("trayTemplate.png", pixels: 18)
try render("trayTemplate@2x.png", pixels: 36)
