### Improvements

- Threads share their nodes with workers by default. A thread whose owner never chose now passes its nodes to its workers, including nodes added later; a thread set to Off stays Off.
- Browser access can be changed from the thread capabilities review without taking the thread off its profile.

## Maintenance review

Worker node sharing defaults on (`node-sharing.ts` `sharesNodesWithWorkers`): an absent `nodePolicy` shares, a stored `shareWithWorkers: false` does not. `updateAgentMetadata` now runs the worker grant after any node or policy change, and the grant re-reads the parent's stored choice in each worker's lane. `set_agent_feature_request` gains optional `keepProfile`, which skips the owner-edit profile detach; non-owner callers never detached. Both are advertised as `server_info.features.workerNodeSharingDefault` and `agentFeatureKeepProfile`, and the client refuses `keepProfile` on a Host that does not advertise it. README is unchanged because the overview does not describe worker node sharing defaults.
