import ExpoModulesCore
import UIKit

public class PaseoTextLayoutModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PaseoTextLayout")
    AsyncFunction("measure") { (rootTag: Int, tags: [Int]) -> [[String: Any]] in
      guard let root = self.appContext?.findView(withTag: rootTag, ofType: UIView.self) else { return [] }
      return tags.compactMap { tag -> [String: Any]? in
        guard let body = self.appContext?.findView(withTag: tag, ofType: UIView.self),
              body.isDescendant(of: root) else { return nil }
        let box = body.convert(body.bounds, to: root)
        var clip = root.bounds
        var ancestor = body.superview
        while let view = ancestor, view !== root {
          guard !view.isHidden, view.alpha > 0 else { return nil }
          if view.clipsToBounds { clip = clip.intersection(view.convert(view.bounds, to: root)) }
          ancestor = view.superview
        }
        guard clip.intersects(box) else { return nil }
        let layout = BodyLayout(root: root)
        layout.collect(body, clip: clip)
        guard !layout.lines.isEmpty else { return nil }
        return ["tag": tag, "x": box.minX, "y": box.minY, "text": layout.text, "lines": layout.lines]
      }
    }.runOnQueue(.main)
  }
}

private final class BodyLayout {
  let root: UIView
  var text = ""
  var lines: [[String: Any]] = []

  init(root: UIView) { self.root = root }

  func collect(_ view: UIView, clip: CGRect) {
    // Markdown hides accessibility descendants when its parent announces the
    // content. That says nothing about the visibility of the rendered glyphs.
    guard !view.isHidden, view.alpha > 0, !(view is UIControl),
          view.accessibilityIdentifier != "thread-selection-ignore" else { return }
    let box = view.convert(view.bounds, to: root)
    let viewport = view.clipsToBounds ? clip.intersection(box) : clip
    if let rendered = view as? UITextView {
      let inset = rendered.textContainerInset
      let origin = rendered.convert(CGPoint(x: inset.left, y: inset.top), to: root)
      append(rendered.layoutManager, rendered.textContainer, origin, viewport)
    } else if view.responds(to: NSSelectorFromString("paseoSelectionLayout")),
              let layout = view.value(forKey: "paseoSelectionLayout") as? [String: Any],
              let manager = layout["manager"] as? NSLayoutManager,
              let container = layout["container"] as? NSTextContainer,
              let origin = layout["origin"] as? NSValue {
      append(manager, container, view.convert(origin.cgPointValue, to: root), viewport)
    } else if view.responds(to: NSSelectorFromString("paseoSelectionCells")),
              let cells = view.value(forKey: "paseoSelectionCells") as? [[String: Any]] {
      for cell in cells {
        guard let value = cell["text"] as? NSAttributedString,
              let rect = cell["rect"] as? NSValue else { continue }
        let frame = view.convert(rect.cgRectValue, to: root)
        appendAttributed(value, frame, viewport.intersection(frame))
      }
    } else if !(view is UILabel), view.responds(to: NSSelectorFromString("attributedText")),
              let value = view.value(forKey: "attributedText") as? NSAttributedString {
      // Fabric paragraphs draw the attributed runs at the view's width.
      appendAttributed(value, box, viewport.intersection(box))
    } else {
      for child in view.subviews { collect(child, clip: viewport) }
    }
  }

  private func appendAttributed(_ value: NSAttributedString, _ frame: CGRect, _ viewport: CGRect) {
    let storage = NSTextStorage(attributedString: value)
    let manager = NSLayoutManager()
    let container = NSTextContainer(size: CGSize(width: frame.width, height: .greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    storage.addLayoutManager(manager)
    manager.addTextContainer(container)
    withExtendedLifetime(storage) { append(manager, container, frame.origin, viewport) }
  }

  private func append(_ manager: NSLayoutManager, _ container: NSTextContainer,
                      _ origin: CGPoint, _ viewport: CGRect) {
    guard let string = manager.textStorage?.string, !string.isEmpty else { return }
    if !text.isEmpty { text.append("\n") }
    let base = text.utf16.count
    text.append(string)
    // Retain the same UTF-16 offsets as nested content scrolls into view.
    guard !viewport.isEmpty else { return }
    let visible = viewport.offsetBy(dx: -origin.x, dy: -origin.y)
    let glyphs = manager.glyphRange(forBoundingRect: visible, in: container)
    manager.enumerateLineFragments(forGlyphRange: glyphs) { rect, used, _, range, _ in
      guard visible.intersects(used), range.length > 0 else { return }
      let chars = manager.characterRange(forGlyphRange: range, actualGlyphRange: nil)
      var end = NSMaxRange(chars)
      while end > chars.location && (string as NSString).character(at: end - 1) == 10 { end -= 1 }
      guard end > chars.location else { return }
      var xs = (chars.location..<end).map { offset -> CGFloat in
        let glyph = manager.glyphIndexForCharacter(at: offset)
        return origin.x + rect.minX + manager.location(forGlyphAt: glyph).x
      }
      // TextKit returns the left edge of each glyph. On RTL lines that is
      // the trailing insertion position, including for a one-glyph line.
      var level: UInt8 = 0
      _ = manager.getGlyphs(in: NSRange(location: range.location, length: 1), glyphs: nil,
                            properties: nil, characterIndexes: nil, bidiLevels: &level)
      if level % 2 == 1 { xs.insert(origin.x + used.maxX, at: 0) }
      else { xs.append(origin.x + used.maxX) }
      let part = rect.intersection(visible)
      guard !part.isEmpty else { return }
      self.lines.append(["start": base + chars.location, "top": origin.y + part.minY,
                         "height": part.height, "naturalBottom": origin.y + rect.maxY,
                         "clipLeft": viewport.minX, "clipRight": viewport.maxX, "xs": xs])
    }
  }
}
