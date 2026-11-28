import Foundation

func release(_ version: String, draft: Bool = false, prerelease: Bool = false) -> CompanionRelease {
  CompanionRelease(tag_name: "companion-v" + version, draft: draft, prerelease: prerelease,
    assets: [.init(name: "Layero-Workspace-\(version)-macos-arm64.zip")])
}

let releases = [
  release("0.9.0"), release("0.10.0"), release("0.8.9"),
  release("5.0.0", draft: true), release("6.0.0", prerelease: true),
  release("9.0.0-beta"), release("09.2.0"), release("../latest"),
  CompanionRelease(tag_name: "companion-v4.0.0", draft: false, prerelease: false, assets: []),
  CompanionRelease(tag_name: "v7.0.0", draft: false, prerelease: false, assets: [])
]
let update = CompanionRelease.newest(in: releases, after: "0.8.0")
precondition(update?.version == "0.10.0")
precondition(update?.url.absoluteString == "https://github.com/LayeroInfra/cloudcli-ui/releases/download/companion-v0.10.0/Layero-Workspace-0.10.0-macos-arm64.zip")
precondition(CompanionRelease.newest(in: releases, after: "0.10.0") == nil)
precondition(CompanionRelease.newest(in: releases, after: "2.0.0") == nil)
precondition(CompanionRelease.newest(in: [], after: "0.8.0") == nil)
