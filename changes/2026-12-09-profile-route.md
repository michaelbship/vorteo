### Features

- Added the daemon's profile route resolver. It follows the profile's model order first: for each allowed model, it walks the owner's account order and picks the first account that offers that exact model with fresh measured room above 1%. A single-model profile stays exact. Models no account offers are skipped. Paid, unmetered and possibly-substituting gateway routes need the owner's explicit account choice. With no eligible route it returns a hold with reasons per model and account, and it reports when the route crosses providers so the caller can hand off context.

## Maintenance review

The account order inventory records the model-first rule. The resolver reuses the account-order selector's capacity check and is not yet wired into launch, the composer or Settings.
