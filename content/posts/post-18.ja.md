---
title: "RBAC の実装。ユーザー、チーム、ロールの関係を設計する"
slug: "post-18"
date: 2024-05-29T10:30:00+08:00
draft: false
image: /images/post-18-cover.jpg
tags: ["RBAC", "権限", "アカウント基盤"]
categories: ["認証"]
description: "ユーザー、チーム、ロールを軸に共通認証基盤の RBAC を組み立てる。"
---

## ばらばらだった権限モデル

共通認証基盤が設立される前には、一部のシステムでは権限をコードに直接埋め込んでいたり、設定ファイルを使用したり、またあるシステムではユーザーとメニューの関連性を直接データベースに保存していたりしました。人材の登録や職務の変更には、各システムごとに権限を変更する必要がありました。実際に監査を行う際には、誰がどのような権限を持っているか、全く明確ではありませんでした。

ですから、行うべきことは、ユーザー、チーム、ロール、権限ポイントを共通認証基盤にまとめて管理することです。同時に、前述したAppRoleの自律性を支えることも必要です。

## 従来の RBAC にチームを加える

クラシックなRBACでは、ユーザー-ロール-パーミンスタイルが基本ですが、私たちは中間に「チーム」を加え、ユーザー-チーム-ロール-パーミンスタイルになりました。主要なエンティティは4つあります：User、Team、Role、Permissionです。ユーザーとチームは多対多の関係にあり、チームに参加すると、TeamMemberを通じて1つまたは複数のロールに接続されます。ロールにはグローバルロールとAppRoleの2種類があります。パーミングポイントは「リソース:操作」という形式で表されます。例えば、dataset:read、order:refundのような形式です。ロールはパーミングポイントにバインドされ、ユーザーはロールを通じて間接的にパーミング権限を得ます。

また、キャラクターの継承もサポートされています。例えば、team-adminはteam-viewerの全ての権限を継承します。管理者は通常のメンバーよりも多くの権限を持つため、このような設定を重複して管理する必要はありません。

## 継承関係をたどって権限を調べる

キャラクターの定義とキャラクターの権限の結合は、二つの表です：

```go
type Role struct {
    ID        int64  `gorm:"primaryKey"`
    AppID     string `gorm:"index"` // 空表示全局角色
    Code      string `gorm:"size:64;uniqueIndex:idx_app_code"`
    Name      string `gorm:"size:128"`
    ParentID  int64  // 角色继承
    IsBuiltin bool
}

type RolePermission struct {
    RoleID     int64  `gorm:"uniqueIndex:idx_role_perm"`
    Permission string `gorm:"uniqueIndex:idx_role_perm;size:64"`
}

func (s *Service) ListUserPermissions(ctx context.Context,
    userID, teamID int64, appID string) ([]string, error) {

    roles, err := s.memberDAO.ListRoles(ctx, teamID, userID, appID)
    if err != nil {
        return nil, err
    }
    // 展开继承链上的所有角色
    allRoles, err := s.roleDAO.ExpandWithParents(ctx, roles)
    if err != nil {
        return nil, err
    }
    return s.permDAO.ListByRoleIDs(ctx, allRoles)
}
```

ListUserPermissionsの処理はそれほど複雑ではありません：まず、ユーザーがこのチームやこのアプリケーションで持っている役割を調べ出し、継承チェーン上のすべての親役割を展開し、最終的に権限ポイントをまとめます。

認証は二段階で行われます。ゲートウェイ層では、粗粒度の判断が行われます。このトークンが特定のルートにアクセスできるかどうかを、JWTに含まれるロール情報で判断するだけで十分です。ビジネスサービス層では、より詳細な判断が行われます。特定のデータにアクセスできるかどうかを、gRPCを通じて共通認証基盤のCheckPermissionを呼び出すか、またはローカルな権限キャッシュを利用します。キャッシュはRedisを使用し、キーはperm:{teamID}:{userID}:{appID}です。メンバー関係やロールの変更があった場合には、自動的に無効になります。

## 一番厄介だったキャッシュ

権限キャッシュの一貫性は、最初に過小評価されていた部分です。メンバーの変更時には、現在のユーザーのキャッシュのみを削除するのは問題ありません。しかし、ロールの権限が変更される際には、そのロール下のすべてのユーザーのキャッシュを削除する必要があります。ユーザーが多いほど、キャッシュのクラッシュが発生する可能性があります。

その後、バージョン番号を使用する方式に変更されました。各チームの権限に関するバージョン番号はRedisに保存され、キャッシュキーにはバージョン番号が含まれています。変更がある際には、バージョンを増やし、古いキャッシュは自然に期限切れになります。ただし、新旧の権限が一時的に共存する期間があり、これも許容できると判断されました。

粒度もまた、注意すべき点です。権限の設定が細かすぎると、設定のメンテナンスコストが高くなります。逆に、粒度が粗すぎると、管理の効果が得られません。私たちの経験では、業務の操作に基づいて、一つのインターフェースにつき一つの権限点を設定し、特別な操作についてはさらに細かく設定することが適切です。

## 人事異動時の権限変更 {#后来}

このモデルが実際に導入された後、人員の配置変更は一か所で権限を変更するだけで済み、監査も一元的にエクスポートできます。AppRoleのアプリケーション自律性とバージョン番号付きの権限キャッシュを組み合わせることで、セキュリティ管理は一元化され、ビジネスラインの柔軟性も保たれます。このユーザー-チーム-ロール-権限のモデルは、後にalchemy-furnaceというオープンソースプロジェクトにも再利用され、別のシナリズムで依然として適用可能です。

> カバー写真：[Office cabinet keys，Neil / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Office_cabinet_keys.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
