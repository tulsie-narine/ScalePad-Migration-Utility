# Privacy Policy — ScalePad Migration Utility

_Last updated: 30 November 2026_

This extension has no backend server, no analytics and no telemetry. Its developer
receives no data from it, ever.

## What it handles

The utility reads data from the vCIO and compliance platforms you are signed in to, and
writes the equivalent records into your own ScalePad account. That data consists of
assessment templates and questionnaires, assessment answers and comments, roadmap and
initiative records, compliance records, and the names and email addresses of the staff
attached to them.

## Where it goes

Data read from a source platform travels from that page to your own ScalePad account at
`api.scalepad.com`, and nowhere else. The extension contacts no other server.

## Credentials

Your ScalePad API key is stored in your browser profile and is sent only to
`api.scalepad.com`. When you migrate between two ScalePad or ControlMap tenants, the second
tenant's key is held in session storage and discarded when the browser closes.

Your source-platform password and session are never read or stored. The utility works
inside your own signed-in tab, so the session stays in that page.

## What is kept on your machine

- A record of what has already been migrated, so that re-running a migration updates
  existing records instead of duplicating them.
- Your client matching choices, so you do not redo them.
- The title and address of the supported page you are currently viewing, shown at the top
  of the panel, together with a short list of recent actions. This is held per tab and
  cleared when the browser closes.

The utility does not read the body text of any page, its headings, or anything you have
selected. Removing the extension removes everything it has stored.

## Site access

Access to each site is opt-in. Chrome asks before the utility can read a platform, and you
can withdraw that access at any time at `chrome://extensions`. Source platforms are
read-only: nothing in Propel Your MSP, MyITProcess or Strategy Overview is ever changed.

## Contact

Questions and issues: https://github.com/tulsie-narine/ScalePad-Migration-Utility/issues
