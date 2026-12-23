### Features

- The folder sidebar's tree is guarded against late and competing writes. A set-up is applied before the rest of its patch, so a folder it makes and the same patch removes is removed like any other. A whole-record write for a removed folder is dropped unless the patch names it in `restoreFolders`, which only the owner's app may send. `treeFolderEdits` sets single fields, so a late rename cannot undo a newer move. `removeExpecting` lets a removal name what the folder is expected to hold; the Host keeps the folder when it holds a child folder or a thread the sender did not know of.

## Maintenance review

Extended the protocol compatibility section with the three patch-only fields and the order inside one patch. The "Folders that hold threads" inventory entry gains one sentence on these wire rules; no interface sends them yet. README overview and onboarding are unchanged.
