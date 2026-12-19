package sh.paseo.scroll

import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import com.facebook.react.R
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val SELECTION_IGNORE_TAG = "thread-selection-ignore"

/** Measure only mounted message bodies during a selection. Both inversion transforms
 * have been applied to the text by the time we ask for its screen coordinates. */
class PaseoTextLayoutModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaseoTextLayout")
    AsyncFunction("measure") { rootTag: Int, tags: List<Int> ->
      val root = appContext.findView<View>(rootTag) ?: return@AsyncFunction emptyList<Map<String, Any>>()
      val origin = IntArray(2)
      root.getLocationOnScreen(origin)
      val density = root.resources.displayMetrics.density
      // Global visible rectangles use root-view coordinates. Convert once to
      // the same thread-relative coordinates as our on-screen text positions.
      val windowOrigin = IntArray(2)
      root.rootView.getLocationOnScreen(windowOrigin)
      tags.mapNotNull { tag ->
        val body = runCatching { appContext.findView<View>(tag) }.getOrNull() ?: return@mapNotNull null
        var parent = body.parent
        while (parent is View && parent !== root) parent = parent.parent
        if (parent !== root) return@mapNotNull null
        if (!body.isShown || !body.getGlobalVisibleRect(Rect())) return@mapNotNull null
        val offset = IntArray(2)
        body.getLocationOnScreen(offset)
        val text = StringBuilder()
        val lines = mutableListOf<Map<String, Any>>()
        fun collect(view: View) {
          // Native code headers use the plain tag. React Native gutters use testID.
          // Accessibility-hidden descendants can still be visible table cells.
          if (view.visibility != View.VISIBLE || view.alpha == 0f ||
              view.tag == SELECTION_IGNORE_TAG ||
              view.getTag(R.id.react_test_id) == SELECTION_IGNORE_TAG) return
          if (view is ViewGroup) {
            for (i in 0 until view.childCount) collect(view.getChildAt(i))
            return
          }
          if (view !is TextView) return
          val layout = view.layout ?: return
          if (layout.text.isEmpty()) return
          if (text.isNotEmpty()) text.append("\n")
          val base = text.length
          text.append(layout.text)
          // Keep offsets stable while a nested scroller moves. Only the
          // visible part of a line can be highlighted or hit by a handle.
          val clip = Rect()
          if (!view.getGlobalVisibleRect(clip)) return
          clip.offset(windowOrigin[0] - origin[0], windowOrigin[1] - origin[1])
          if (!clip.intersect(0, 0, root.width, root.height)) return
          val location = IntArray(2)
          view.getLocationOnScreen(location)
          val x = location[0] - origin[0] + view.totalPaddingLeft - view.scrollX
          val y = location[1] - origin[1] + view.totalPaddingTop - view.scrollY
          val first = layout.getLineForVertical(clip.top - y)
          val last = layout.getLineForVertical(clip.bottom - 1 - y)
          for (line in first..last) {
            // getLineForVertical clamps outside positions to the nearest line.
            val top = maxOf(clip.top, y + layout.getLineTop(line))
            val naturalBottom = y + layout.getLineBottom(line)
            val bottom = minOf(clip.bottom, naturalBottom)
            if (top >= bottom || x + layout.getLineRight(line) <= clip.left ||
                x + layout.getLineLeft(line) >= clip.right) continue
            val start = layout.getLineStart(line)
            val end = layout.getLineVisibleEnd(line)
            if (start >= end) continue
            val xs = (start..end).map { i ->
              // A soft wrap shares an offset with the next line's leading edge.
              val cursor = if (i == end && end == layout.getLineEnd(line)) {
                if (layout.getParagraphDirection(line) < 0) layout.getLineLeft(line) else layout.getLineRight(line)
              } else layout.getPrimaryHorizontal(i)
              (x + cursor) / density
            }
            lines.add(mapOf(
              "start" to base + start,
              "top" to top / density,
              "height" to (bottom - top) / density,
              "naturalBottom" to naturalBottom / density,
              "clipLeft" to clip.left / density,
              "clipRight" to clip.right / density,
              "xs" to xs
            ))
          }
        }
        collect(body)
        if (lines.isEmpty()) return@mapNotNull null
        mapOf("tag" to tag, "x" to (offset[0] - origin[0]) / density,
          "y" to (offset[1] - origin[1]) / density, "text" to text.toString(), "lines" to lines)
      }
    }.runOnQueue(Queues.MAIN)
  }
}
