// Local, one-image stdin/stdout adapter. Never send names or image bytes to a service.
import Foundation
import ImageIO
import Vision

struct Observation: Encodable {
    let text: String
    let box: [Double]
    let confidence: Float
}

do {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard data.count <= 12 * 1024 * 1024,
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          CGImageSourceGetCount(source) == 1,
          let meta = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = meta[kCGImagePropertyPixelWidth] as? Int,
          let height = meta[kCGImagePropertyPixelHeight] as? Int,
          (1...12000).contains(width), (1...12000).contains(height),
          width * height <= 24000000,
          (meta[kCGImagePropertyOrientation] as? Int ?? 1) == 1,
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { exit(2) }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    let observations = (request.results ?? []).compactMap { item -> Observation? in
        guard let best = item.topCandidates(1).first else { return nil }
        let rect = item.boundingBox
        return Observation(text: best.string, box: [rect.minX, 1 - rect.maxY, rect.width, rect.height],
                           confidence: best.confidence)
    }
    guard observations.count <= 500 else { exit(2) }
    FileHandle.standardOutput.write(try JSONEncoder().encode(observations))
} catch {
    exit(3)
}
