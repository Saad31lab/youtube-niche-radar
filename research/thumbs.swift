import Foundation
import Vision
import AppKit
// usage: swift thumbs.swift <dir>  → one JSON line per .jpg: id, text boxes, face boxes (coordinates 0..1, origin top-left)
let dir = CommandLine.arguments[1]
let files = (try? FileManager.default.contentsOfDirectory(atPath: dir))?.filter { $0.hasSuffix(".jpg") }.sorted() ?? []
for f in files {
  guard let img = NSImage(contentsOfFile: dir + "/" + f), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
  let text = VNRecognizeTextRequest(); text.recognitionLevel = .accurate; text.usesLanguageCorrection = false
  let face = VNDetectFaceRectanglesRequest()
  try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([text, face])
  var t: [[String: Any]] = []
  for o in text.results ?? [] { if let c = o.topCandidates(1).first, c.confidence > 0.4 { let b = o.boundingBox; t.append(["s": c.string, "x": b.minX, "y": 1 - b.maxY, "w": b.width, "h": b.height]) } }
  var fc: [[String: Any]] = []
  for o in face.results ?? [] { let b = o.boundingBox; fc.append(["x": b.minX, "y": 1 - b.maxY, "w": b.width, "h": b.height]) }
  let obj: [String: Any] = ["id": String(f.dropLast(4)), "text": t, "faces": fc]
  if let d = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: d, encoding: .utf8) { print(s) }
}
