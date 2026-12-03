// Draws the UnCensored app icon. Usage: swift tools/make-icon.swift <out.png> [launcher|setup]
// Concept: a lime music note breaking through a snapped black "censor" bar.
import AppKit

let args = CommandLine.arguments
let out = args.count > 1 ? args[1] : "icon.png"
let variant = args.count > 2 ? args[2] : "launcher"
let S: CGFloat = 1024

let lime = NSColor(srgbRed: 0.89, green: 1.0, blue: 0.36, alpha: 1)
let limeDeep = NSColor(srgbRed: 0.70, green: 0.86, blue: 0.16, alpha: 1)
let ink = NSColor(srgbRed: 0.055, green: 0.055, blue: 0.065, alpha: 1)

let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(S), pixelsHigh: Int(S), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let cg = NSGraphicsContext.current!.cgContext

// macOS icon grid: 824×824 body with 100 px margins, continuous-corner squircle.
let body = CGRect(x: 100, y: 100, width: 824, height: 824)
let squircle = NSBezierPath(roundedRect: body, xRadius: 185, yRadius: 185)
cg.saveGState()
cg.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: NSColor.black.withAlphaComponent(0.45).cgColor)
ink.setFill(); squircle.fill()
cg.restoreGState()
cg.saveGState()
squircle.addClip()
NSGradient(colors: [NSColor(srgbRed: 0.17, green: 0.17, blue: 0.19, alpha: 1), NSColor(srgbRed: 0.07, green: 0.07, blue: 0.08, alpha: 1)])!
    .draw(in: body, angle: -90)
// soft lime glow behind the note
NSGradient(colors: [lime.withAlphaComponent(0.28), lime.withAlphaComponent(0)])!
    .draw(fromCenter: CGPoint(x: 512, y: 520), radius: 0, toCenter: CGPoint(x: 512, y: 520), radius: 420, options: [])

// --- music note (beamed eighth notes) ---
func noteHead(_ c: CGPoint) -> NSBezierPath {
    let p = NSBezierPath(ovalIn: CGRect(x: -88, y: -62, width: 176, height: 124))
    var t = AffineTransform(); t.translate(x: c.x, y: c.y); t.rotate(byDegrees: 24)
    p.transform(using: t); return p
}
let beam = NSBezierPath()
beam.move(to: CGPoint(x: 432, y: 745)); beam.line(to: CGPoint(x: 734, y: 795))
beam.line(to: CGPoint(x: 734, y: 705)); beam.line(to: CGPoint(x: 432, y: 655)); beam.close()
// Each part is filled on its own so overlapping contours never cancel out.
let noteParts = [noteHead(CGPoint(x: 378, y: 330)), noteHead(CGPoint(x: 640, y: 380)),
                 NSBezierPath(rect: CGRect(x: 432, y: 330, width: 40, height: 420)),
                 NSBezierPath(rect: CGRect(x: 694, y: 380, width: 40, height: 420)), beam]
cg.saveGState()
cg.setShadow(offset: .zero, blur: 40, color: lime.withAlphaComponent(0.55).cgColor)
cg.beginTransparencyLayer(auxiliaryInfo: nil)
lime.setFill(); noteParts.forEach { $0.fill() }
cg.endTransparencyLayer()
cg.restoreGState()
for part in noteParts {
    cg.saveGState(); part.addClip()
    NSGradient(colors: [lime, limeDeep])!.draw(in: CGRect(x: 280, y: 250, width: 480, height: 560), angle: -90)
    cg.restoreGState()
}

// --- snapped censor bar across the note ---
func barPiece(_ rect: CGRect, rotate deg: CGFloat, around pivot: CGPoint) -> NSBezierPath {
    let p = NSBezierPath(roundedRect: rect, xRadius: 14, yRadius: 14)
    var t = AffineTransform(); t.translate(x: pivot.x, y: pivot.y); t.rotate(byDegrees: deg); t.translate(x: -pivot.x, y: -pivot.y)
    p.transform(using: t); return p
}
let left = barPiece(CGRect(x: 150, y: 500, width: 330, height: 112), rotate: -9, around: CGPoint(x: 480, y: 556))
let right = barPiece(CGRect(x: 548, y: 470, width: 330, height: 112), rotate: 8, around: CGPoint(x: 548, y: 526))
for piece in [left, right] {
    cg.saveGState()
    cg.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: NSColor.black.withAlphaComponent(0.6).cgColor)
    ink.setFill(); piece.fill()
    cg.restoreGState()
    lime.withAlphaComponent(0.85).setStroke(); piece.lineWidth = 6; piece.stroke()
}
cg.restoreGState()

// --- setup variant: small gear badge ---
if variant == "setup" {
    let c = CGPoint(x: 790, y: 234), r: CGFloat = 122
    cg.saveGState()
    cg.setShadow(offset: CGSize(width: 0, height: -6), blur: 18, color: NSColor.black.withAlphaComponent(0.5).cgColor)
    let gear = NSBezierPath()
    let teeth = 8
    for i in 0..<(teeth * 2) {
        let a0 = CGFloat(i) * .pi / CGFloat(teeth) - .pi / CGFloat(teeth * 2)
        let a1 = a0 + .pi / CGFloat(teeth)
        let rr = i % 2 == 0 ? r : r * 0.78
        let p0 = CGPoint(x: c.x + cos(a0) * rr, y: c.y + sin(a0) * rr)
        let p1 = CGPoint(x: c.x + cos(a1) * rr, y: c.y + sin(a1) * rr)
        if i == 0 { gear.move(to: p0) } else { gear.line(to: p0) }
        gear.line(to: p1)
    }
    gear.close()
    lime.setFill(); gear.fill()
    cg.restoreGState()
    ink.setFill(); NSBezierPath(ovalIn: CGRect(x: c.x - 44, y: c.y - 44, width: 88, height: 88)).fill()
}

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
