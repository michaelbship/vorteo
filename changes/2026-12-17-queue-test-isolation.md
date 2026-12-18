### Maintenance

- Isolate queue attachment tests from provider discovery.

## Maintenance review

The attachment suite loaded native platform code through the provider snapshot hook. An empty provider list keeps all ten cases focused on the queue without changing runtime behavior.
