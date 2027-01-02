# Looking after the start page's repository

For whoever runs the `beluga-labs` organisation. This file is not published (`packages/start/build.mjs` leaves it out).

Who can push to `beluga-labs/beluga-labs.github.io` decides what code runs on the phones of everyone who uses the start page. So as few people and programs as possible can, and each change can be seen.

The organisation is on GitHub's free plan. Everything below works there, because the repository is public. Steps 2 to 6 were done on 2 January 2027, and a push that rewrites `main` was tried and refused. Step 1 is done in GitHub's settings by the owner; check it with the commands there.

## 1. Before it: the accounts

1. Turn on two-factor sign-in for your own account, with a passkey or a security key and not SMS. Keep the recovery codes offline.
2. Require it in the organisation: **Settings › Authentication security › Require two-factor authentication**. The API can only read this setting:

   ```sh
   gh api orgs/beluga-labs --jq .two_factor_requirement_enabled   # false on 2 January 2027; must say true
   ```

3. Keep members at read access, and let only owners make repositories:

   ```sh
   gh api -X PATCH orgs/beluga-labs -f default_repository_permission=read -F members_can_create_repositories=false
   ```

   This needs the `admin:org` scope: `gh auth refresh -s admin:org`, and afterwards `gh auth refresh -r admin:org`.

## 2. The repository

```sh
R=beluga-labs/beluga-labs.github.io
gh repo create "$R" --public --description "Beluga's start page: opens Beluga on a phone. Built from beluga-labs/beluga." --homepage https://beluga-labs.github.io/
gh api -X PATCH "repos/$R" -F has_issues=false -F has_wiki=false -F has_projects=false -F allow_auto_merge=false
gh api -X PUT repos/beluga-labs/beluga/private-vulnerability-reporting
```

Questions belong in `beluga-labs/beluga`, so issues and the wiki are off here. `SECURITY.md` sends reports to that repository too, where private reporting is still off: the last command turns it on.

## 3. The first version

The page alone went online first, built with `node packages/start/build.mjs <folder>`, as no release knew it yet. Each release adds its version from then on. By hand, from the checkout of a release's tag:

```sh
node scripts/publish-start-page.mjs --root <the release's web page> --push         # says what would change
```

Look at it, then do step 4 to 6, and then push with `--yes`. The command waits until GitHub shows the page and checks each file. GitHub turns Pages on by itself with the first push to a repository of this name.

## 4. Pages, from the branch

```sh
gh api -X POST "repos/$R/pages" -f build_type=legacy -f 'source[branch]=main' -f 'source[path]=/'
gh api -X PUT "repos/$R/pages" -F https_enforced=true
gh api "repos/$R/pages" --jq '{html_url, https_enforced, build_type, source}'
```

## 5. Who may push

Two rulesets. The first lets one account change branches and tags. The second has no exception, not even for that account: history is never rewritten and `main` is never deleted, so a bad version can't be hidden.

```sh
ME=$(gh api user --jq .id)
for KIND in branch tag; do
  gh api -X POST "repos/$R/rulesets" --input - <<JSON
{ "name": "Only the publisher ($KIND)", "target": "$KIND", "enforcement": "active",
  "bypass_actors": [{ "actor_id": $ME, "actor_type": "User", "bypass_mode": "always" }],
  "conditions": { "ref_name": { "include": ["~ALL"], "exclude": [] } },
  "rules": [{ "type": "creation" }, { "type": "update" }, { "type": "deletion" }] }
JSON
done
gh api -X POST "repos/$R/rulesets" --input - <<'JSON'
{ "name": "Never rewritten", "target": "branch", "enforcement": "active", "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [{ "type": "deletion" }, { "type": "non_fast_forward" }] }
JSON
gh api "repos/$R/rulesets" --jq '.[] | {name, target, enforcement}'
```

If releases are signed commits, add `{ "type": "required_signatures" }` to the second one. Then a stolen GitHub token alone can't publish.

## 6. No workflows, apps or keys

GitHub deploys a Pages branch with an Actions run of its own. So Actions stays on, but only for GitHub's own actions, and with a token that can only read:

```sh
gh api -X PUT "repos/$R/actions/permissions" -F enabled=true -f allowed_actions=selected
gh api -X PUT "repos/$R/actions/permissions/selected-actions" -F github_owned_allowed=true -F verified_allowed=false
gh api -X PUT "repos/$R/actions/permissions/workflow" -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false
```

The publisher removes every file it didn't make, so a workflow file doesn't outlive the next release.

These must all be empty, and no installed app may reach the repository:

```sh
gh api "repos/$R/keys"                                   # deploy keys
gh api "repos/$R/hooks"
gh api "repos/$R/collaborators?affiliation=outside"
gh api orgs/beluga-labs/installations --jq '.installations[] | {app_slug, repository_selection, contents: .permissions.contents}'
```

On 2 January 2027 one app with write access to contents is installed (`ratel-ai`), for selected repositories only. Never add this repository to it, and never give an app all repositories.

## No second page

A GitHub page of any other repository in the organisation is at `beluga-labs.github.io/<name>/`: the same address for a browser, so its code could
open everyone's computers. Never turn one on. `--push` looks first and refuses. To look yourself, which must name this repository alone:

```sh
gh api 'orgs/beluga-labs/repos?per_page=100' --paginate --jq '.[] | select(.has_pages) | .full_name'
```

And let nobody make one: **Organisation › Settings › Member privileges › Pages creation**, off.

## 7. After each release

`scripts/release-mac.mjs` checks the page before it offers the version. To look again at any time:

```sh
node scripts/publish-start-page.mjs --check https://beluga-labs.github.io/ --version 3.17.0
gh api "repos/$R/commits?per_page=5" --jq '.[] | {sha: .sha[0:9], date: .commit.committer.date, who: .committer.login, what: .commit.message}'
```

Watch the repository (**Watch › All Activity**), so that a push you didn't make reaches you.

## If something wrong was published

1. If only one version is bad, remove its `/v/<build>/` folder: phones don't open a build whose list is gone. Otherwise turn the page off at once: `gh api -X DELETE "repos/$R/pages"`. New phones can't open it then. Phones that have it keep what they have until they look for a new version.
2. Sign out every session and revoke every token of the account that pushed.
3. Publish a good version over it, turn Pages on again, and check it from another computer.
4. Tell people, in a release note and a security advisory in `beluga-labs/beluga`.

## What stays open

- **An owner can undo all of this.** Whoever takes over an owner's account can change the rules, then the page. Two-factor sign-in is what stands before that. A free organisation has no rule that stops its own owner.
- **GitHub serves the page.** GitHub could change it, and so could anyone who breaks into GitHub Pages.
- **A phone can't know by itself that a build is the right one.** It checks each file against a list from the same place. Whoever can change the files can change the list. Only a comparison with a build of your own shows it (README).
- **No headers of our own.** GitHub Pages sends none, so the page's rules stand in its HTML. `frame-ancestors` doesn't work there, so the page has to refuse by itself to run inside another site's frame.
- **Push rules by file path** (for example, never `.github/workflows/`) are for private repositories on a paid plan.
- **Limits.** A site may have 1 GB, 100 GB of traffic a month and 10 builds an hour. The last two are soft.
