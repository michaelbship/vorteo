### Fixes

- Opening the app made three requests per task for every sidebar workspace row, including rows hidden in collapsed projects, so a large sidebar sent hundreds of queue and sub-agent requests at startup. Rows now ask for their tasks' queues and sub-agents only once they are shown, take the queue from the subscription's reply instead of reading it again, and keep the other subscriptions when a task joins or leaves a row; with 30 projects of 12 tasks and 3 expanded, startup sends 72 of these requests instead of 1,080.

## Maintenance review

App only (the sidebar row's activity badges and the workspace queue and sub-agent counts), with no wire or schema change; badges in a collapsed project fill in when it is expanded. The feature inventory, README overview and onboarding are unchanged.
