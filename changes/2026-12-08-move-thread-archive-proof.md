### Maintenance

- Added a test for the regroup sequence: threads moved out of a workspace on a shared folder, then that workspace archived, with the folder, the neighbouring workspace and the moved threads left untouched.

## Maintenance review

Test only. It records one limit that the inventory entry now states: terminals and workspace scripts stay with the workspace they were started in, so archiving that workspace stops them even after their thread moved. README overview and onboarding are unchanged.
