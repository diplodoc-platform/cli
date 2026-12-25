# Notice to external contributors


## General info

Hello! In order for us (YANDEX LLC) to accept patches and other contributions from you, you will have to adopt our Yandex Contributor License Agreement (the “**CLA**”). The current version of the CLA can be found here:
1) https://yandex.ru/legal/cla/?lang=en (in English) and 
2) https://yandex.ru/legal/cla/?lang=ru (in Russian).

By adopting the CLA, you state the following:

* You obviously wish and are willingly licensing your contributions to us for our open source projects under the terms of the CLA,
* You have read the terms and conditions of the CLA and agree with them in full,
* You are legally able to provide and license your contributions as stated,
* We may use your contributions for our open source projects and for any other our project too,
* We rely on your assurances concerning the rights of third parties in relation to your contributions.

If you agree with these principles, please read and adopt our CLA. By providing us your contributions, you hereby declare that you have already read and adopt our CLA, and we may freely merge your contributions with our corresponding open source project and use it in further in accordance with terms and conditions of the CLA.

## Provide contributions 

If you have already adopted terms and conditions of the CLA, you are able to provide your contributions. When you submit your pull request, please add the following information into it:

```
I hereby agree to the terms of the CLA available at: [link].
```

Replace the bracketed text as follows:
* [link] is the link to the current version of the CLA: https://yandex.ru/legal/cla/?lang=en (in English) or https://yandex.ru/legal/cla/?lang=ru (in Russian).

It is enough to provide us such notification once. 

## Browser integration checks

Pull requests into `master` or `main`, including release-please pull requests,
also run the public Diplodoc browser testpack against the pull request head.
The PR check is `Public browser testpack / Run E2E Tests`.
Published stable GitHub releases and manual stable runs repeat the check on
the event commit before npm publication. Only the publish job can request
an OIDC token. Drafts, GitHub prereleases and deprecation skip browser tests.

Dispatch a prerelease from an unprotected branch. It uses the same browser
gate. Simple branch names keep their npm tag. For names such as `fix/search`,
`latest` or `v2`, the tag is `branch-` followed by the first 16 hex digits of
the branch name's SHA-256. The version is `0.0.0-rc-<tag>-<run_id>`.

To reproduce a run, download `e2e-source` and use the metapackage and candidate
commits in `e2e-source.json`. The `test-results` artifact contains the HTML report,
JSON results, and available traces.
[Local reproduction steps](https://github.com/diplodoc-platform/diplodoc/blob/master/DEVELOPMENT.md#reproduce-the-public-browser-check)

## Other questions

If you have any questions, please mail us at opensource@yandex-team.ru.
