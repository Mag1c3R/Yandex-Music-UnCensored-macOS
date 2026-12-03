// Draws the UnCensored icon. Usage: swift tools/make-icon.swift <out.png> [launcher|setup|flat] [size]
// The mark: a bold yellow note cut by a diagonal black "censor" slice, in the
// black-and-yellow look of the Yandex Music UI (same geometry as the Android icon,
// app/src/main/res/drawable/ic_launcher_foreground.xml, 108-unit grid).
import AppKit

let args = CommandLine.arguments
let out = args.count > 1 ? args[1] : "icon.png"
let variant = args.count > 2 ? args[2] : "launcher"
let S = CGFloat(args.count > 3 ? Double(args[3]) ?? 1024 : 1024)

let yellow = NSColor(srgbRed: 1, green: 0.898, blue: 0, alpha: 1)   // #FFE500
let black = NSColor(srgbRed: 0, green: 0, blue: 0, alpha: 1)

let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(S), pixelsHigh: Int(S), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let cg = NSGraphicsContext.current!.cgContext
cg.setShouldAntialias(true)
// Work in a y-down space like the SVG/vector source.
cg.translateBy(x: 0, y: S)
cg.scaleBy(x: 1, y: -1)

let background: NSColor, note: NSColor
let body: CGRect, radius: CGFloat, region: (CGFloat, CGFloat) // grid units shown edge to edge
switch variant {
case "setup":
    background = yellow; note = black
    body = CGRect(x: S * 100 / 1024, y: S * 100 / 1024, width: S * 824 / 1024, height: S * 824 / 1024)
    radius = S * 185 / 1024; region = (18, 90)
case "flat":
    background = black; note = yellow
    body = CGRect(x: 0, y: 0, width: S, height: S)
    radius = S * 0.22; region = (16, 92)
default: // launcher: macOS icon grid, 824 px body with 100 px margins
    background = black; note = yellow
    body = CGRect(x: S * 100 / 1024, y: S * 100 / 1024, width: S * 824 / 1024, height: S * 824 / 1024)
    radius = S * 185 / 1024; region = (18, 90)
}

let tile = CGPath(roundedRect: body, cornerWidth: radius, cornerHeight: radius, transform: nil)
if variant != "flat" {
    cg.saveGState()
    cg.setShadow(offset: CGSize(width: 0, height: S * 10 / 1024), blur: S * 26 / 1024, color: NSColor.black.withAlphaComponent(0.35).cgColor)
    cg.addPath(tile); cg.setFillColor(background.cgColor); cg.fillPath()
    cg.restoreGState()
} else {
    cg.addPath(tile); cg.setFillColor(background.cgColor); cg.fillPath()
}

cg.saveGState()
cg.addPath(tile); cg.clip()
// Map grid units region.0...region.1 onto the tile.
let k = body.width / (region.1 - region.0)
cg.translateBy(x: body.minX - region.0 * k, y: body.minY - region.0 * k)
cg.scaleBy(x: k, y: k)
// <group scale=0.85 pivot=54,54>
cg.translateBy(x: 54, y: 54); cg.scaleBy(x: 0.85, y: 0.85); cg.translateBy(x: -54, y: -54)

cg.setFillColor(note.cgColor)
cg.addPath(CGPath(roundedRect: CGRect(x: 52, y: 26, width: 26, height: 16), cornerWidth: 4, cornerHeight: 4, transform: nil)) // flag
cg.fillPath()
cg.fill(CGRect(x: 52, y: 30, width: 10, height: 40))                                                                          // stem
cg.fillEllipse(in: CGRect(x: 49 - 13, y: 70 - 13, width: 26, height: 26))                                                      // head
// The slice: <group rotation=-30 pivot=57,47> rect x 8..106, y 44.5..49.5
cg.translateBy(x: 57, y: 47); cg.rotate(by: -30 * .pi / 180); cg.translateBy(x: -57, y: -47)
cg.setFillColor(background.cgColor)
cg.fill(CGRect(x: 8, y: 44.5, width: 98, height: 5))
cg.restoreGState()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print(out)
