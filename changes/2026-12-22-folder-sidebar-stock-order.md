### Improvements

- With no Thread order set, a folder's threads keep coming most urgent first after you drag, move or file one. Only the thread you drag keeps its spot. Before, any such change fixed the order of the whole folder.

## Maintenance review

The one change to the folder sidebar while no layout setting is chosen. It needs a Host that advertises `threadSpots`; with an older one the saved order is drawn as before. A list saved before spots existed names no dragged thread, so its threads sort and its folders keep their places. The Thread order entry of the inventory says so. README unaffected.
