### Fixes

- Refuse cyclic thread ancestry during first use of a Node, protect concurrent attachment edits, and explain unavailable Nodes in status without contacting them.

## Maintenance review

- First use takes the latest saved attachment under the record write queue, then publishes its durable pin to live tools. Concurrent first uses walk ancestors in order for each Node. Status skips refused Nodes during telemetry refresh.
