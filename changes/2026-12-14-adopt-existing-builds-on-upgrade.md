### Fixes

- Adopt an existing `Vorteo :: Builds` workspace and live Builds thread on Host upgrade instead of creating a duplicate standing Builds workspace and agent.

## Maintenance review

Updated `ensure-system-project.ts` and `builds-agent.ts` with focused regression tests so upgrading an existing Host preserves its existing `Vorteo :: Builds` workspace and live thread without duplicating them. Product overview and onboarding are unchanged.
