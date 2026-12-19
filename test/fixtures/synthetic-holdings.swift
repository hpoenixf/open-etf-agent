// Two synthetic screen crops. Emit PNG bytes to the test, no file or live account.
import AppKit
import Foundation

let page = CommandLine.arguments.last
let canvas = NSImage(size: NSSize(width: 1536, height: 696))
canvas.lockFocus()
NSColor.white.setFill()
NSRect(x: 0, y: 0, width: 1536, height: 696).fill()
let font = NSFont.monospacedSystemFont(ofSize: 42, weight: .medium)
func line(_ text: String, _ y: Int) {
    (text as NSString).draw(at: NSPoint(x: 38, y: y),
        withAttributes: [.font: font, .foregroundColor: NSColor.black])
}
line("As of 2030-01-31", 600)
line("Total CNY 1000.00", 505)
line("Code     Fund    Class   Amount     Units     Gain", 400)
let shared = "000002   Atlas     C     200.00     185.50    -2.00"
if page == "1" {
    line("000001   Atlas     A     100.00      90.00    +3.50", 300)
    line(shared, 200)
} else {
    line(shared, 300)
    line("000003   Delta     A     30...      260.00    +4.00", 200)
    line("000004   Solar     A     ****       370.00    -5.25", 100)
}
canvas.unlockFocus()
let bitmap = NSBitmapImageRep(data: canvas.tiffRepresentation!)!
FileHandle.standardOutput.write(bitmap.representation(using: .png, properties: [:])!)
