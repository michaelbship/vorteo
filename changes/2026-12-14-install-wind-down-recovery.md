### Fixes

- A Lab update whose Host restart fails because its hold ended unsettled no longer requests a rollback restart, which held new messages and stopped the same agents a second time. It selects the previous release again and leaves the Host running.
- Every running turn is told its stop time and can be stopped at it. A turn that was prepared before the hold carried a stop time, or whose preparation failed once, is prepared again instead of staying untellable and failing the installation for everyone.
- A turn a provider begins during a brief continuation capture, as an idle-only restart takes, is no longer sent the installation notice.
- An installation whose hold the daemon never accepts fails after fifteen minutes and releases the hold, instead of waiting with no bound.
- The failure detail says what the target still reported and no longer names an action a failed installation does not offer.
- The timeline says a turn was stopped only once it did stop, and says the truth when a provider could not receive the installation notice.

## Maintenance review

Closed the remaining dead ends of the installation wind-down: the Lab update's rollback restart after a hold that restarted nothing, turns left untold when the stop time arrived after their preparation, and a hold never accepted. Cases cover the Lab update asking for no second restart, a turn told after the stop time arrives and then stopped, and the unaccepted hold's bound. The installation reference describes the outcomes; the customizations inventory is unchanged. README overview and onboarding are unchanged.
