---
title: "複雑な料金ルールを設定で切り替える課金エンジン"
slug: "post-10"
date: 2024-01-25T10:30:00+08:00
draft: false
image: /images/post-10-cover.jpg
tags: ["課金エンジン", "ルールエンジン", "決済"]
categories: ["決済"]
description: "コードに直接書いていた手数料の計算方法を、設定で変更できるようにした。"
---

## 加盟店が増えるたびにリリースが必要だった

共通決済基盤に接続する加盟店の料金体系はばらばらだった。一件あたりの固定手数料、取引金額に応じた段階料金、月額上限、「新規加盟店は最初の3か月無料、その後は0.6%」という期間条件もある。最初の版では加盟店が増えるたびにコードを修正してリリースし、運用担当者がチャットで開発者に料率変更を催促していた。これでは続かない。

目標は明確だった。管理画面でルールを設定し、課金エンジンがリアルタイムで手数料を計算する。コード変更もリリースも不要で、後から計算結果を追跡して照合できるようにする。

## 課金処理を3層に分ける

1. 課金の次元：取引額、件数、加盟店のランク、取引の時間、チャネル。これらはオーダーのコンテキストから抽出されます。
2. ルール：一連の条件と、一つの課金方法です。条件は`AND/OR`の組み合わせをサポートしており、課金方法には固定料金、比例料金、階層制、上限設定、月間定額などがあります。
3. ポリシー：ある加盟店は、1つまたは複数のポリシーを登録できます。ポリシーは優先順位に応じて適用され、最初のポリシーが優先されます。または、複数のポリシーが重ね合わされます。

ルールの保存には、DSLを使用するのではなく、JSON形式で構造化された保存方法を採用しています。これにより、運用が容易になり、バージョン管理も容易になります。

```json
{
  "policy_id": "P_NEW_USER_3M",
  "priority": 100,
  "rules": [
    {
      "when": { "all": [
        { "field": "merchant.tags", "op": "contains", "value": "new" },
        { "field": "trade.created_at", "op": "before",
          "value": "merchant.joined_at + P3M" }
      ]},
      "then": { "type": "fixed", "amount": 0 }
    },
    {
      "when": { "all": [
        { "field": "trade.amount", "op": ">=", "value": 0 }
      ]},
      "then": { "type": "rate", "rate": "0.006",
                "min_fee": "0.01", "cap_monthly": "500.00" }
    }
  ]
}
```

## 評価器を自作する

エンジンの入り口は`Calculator`です：注文のコンテキストから次元を抽出し、戦略は優先順位に応じて整理され、ルールチェーンが順番に評価されます。最初のルールにマッチした場合、以下のように返信されます：

```go
type Dimension struct {
    MerchantID string
    Tags       []string
    JoinedAt   time.Time
    Amount     decimal.Decimal
    CreatedAt  time.Time
    Channel    string
}

type Calculator struct {
    policyRepo PolicyRepo
    capRepo    MonthlyCapRepo
}

func (c *Calculator) Fee(ctx context.Context, d Dimension) (decimal.Decimal, string, error) {
    policies, err := c.policyRepo.ListByMerchant(ctx, d.MerchantID)
    if err != nil {
        return decimal.Zero, "", err
    }
    sort.Slice(policies, func(i, j int) bool {
        return policies[i].Priority > policies[j].Priority
    })

    for _, p := range policies {
        for _, r := range p.Rules {
            if !match(r.When, d) {
                continue
            }
            fee, err := c.apply(ctx, r.Then, d)
            if err != nil {
                return decimal.Zero, "", err
            }
            return fee, p.PolicyID, nil
        }
    }
    return decimal.Zero, "", ErrNoPolicyMatched
}
```

`match` 私は引表現式エンジンを持っていません。自分で小さな評価器を作成しましたが、使用可能な演算子は限られています：

```go
func match(node ConditionNode, d Dimension) bool {
    if len(node.All) > 0 {
        for _, n := range node.All {
            if !match(n, d) {
                return false
            }
        }
        return true
    }
    if len(node.Any) > 0 {
        for _, n := range node.Any {
            if match(n, d) {
                return true
            }
        }
        return false
    }
    actual := extract(d, node.Field)
    return compare(actual, node.Op, node.Value)
}
```

第一版の時は、直接DroolsやGoのエコーメディア内の表現式ライブラリを利用することを検討しましたが、その後それを断念しました。一つには、チームが別のDSLを学習する必要があったからです。二つには、表現式ライブラリに問題がある場合、調整が困難だったからです。私の評価器は200行余りしかありませんが、オペレータはすべての実際のシナリズムをカバーしています。問題が発生した場合、ログを確認するだけで問題の位置を特定できます。

階段型料金と月間上限設定は、比較的複雑な課金方法です：

```go
func (c *Calculator) apply(ctx context.Context, action Action, d Dimension) (decimal.Decimal, error) {
    switch action.Type {
    case "fixed":
        return decimal.NewFromFloat(action.Amount), nil
    case "rate":
        fee := d.Amount.Mul(action.Rate)
        if action.MinFee.GreaterThan(decimal.Zero) && fee.LessThan(action.MinFee) {
            fee = action.MinFee
        }
        if action.CapMonthly.GreaterThan(decimal.Zero) {
            used, _ := c.capRepo.MonthUsed(ctx, d.MerchantID, d.CreatedAt)
            remain := action.CapMonthly.Sub(used)
            if remain.LessThanOrEqual(decimal.Zero) {
                return decimal.Zero, nil
            }
            if fee.GreaterThan(remain) {
                fee = remain
            }
        }
        return fee, nil
    case "tiered":
        return applyTiered(action.Tiers, d.Amount), nil
    }
    return decimal.Zero, fmt.Errorf("unknown action type: %s", action.Type)
}
```

金額は必ず`shopspring/decimal`を使用し、float64は絶対に使用しない。これは支払い処理における基本原則です。

## 三つの落とし穴

月間の上限を超える並行処理の問題は本当に困ったことです。一つの注文を処理するには、「今月に既に受け取った」という情報を読み取り、その後、現在の料金をcap表に書き戻します。二つの並行処理が同時に行われると、上限を超えてしまいます。最終的に、`INSERT ... ON DUPLICATE KEY UPDATE used = used + ?`という原子更新処理に変更しました。これは`merchant_id + yyyymm`というユニークインデックスを使用しています。まず原子的に値を増やし、その後、超過していないかを判断し、超過した部分は0にリトライします。

二つ目は段階料金の解釈だった。該当する料率を全額に適用するのか、金額帯ごとに累進計算するのか。運用担当者と何度も確認して、両方が必要だと分かった。そこで action に `tier_mode: "full" | "progressive"` を追加し、設定で選べるようにした。

第三に、ルールの公表です。各運営でルールを変更する際には、新しいバージョン番号を生成します。注文情報には、`policy_id + version`という情報が記録され、対照表を作成する際に、その注文がどのルールに基づいて処理されたかを正確に確認できます。新しいルールは、まず許可リストの加盟店に24時間かけて試験的に導入し、その後全量に拡大します。

## 運用担当者が料率を変更する手順 {#后来}

このエンジンがオンラインになった後、新しい加盟店の手数料の設定は「スケジュール待ちの開発」から、運営バックエンドでの自動処理に変わり、数分で完了できます。各手数料には規則のバージョンが含まれており、照合と顧客の苦情処理もずいぶん簡単になりました。ルールエンジンのことですが、私の経験では、大きくて完全なものを追求する必要はありません。業務をカバーでき、調整が可能で、グレー状態での運用も可能であれば、それで十分です。

> カバー写真：[Ralf Steinberger / Flickr](https://www.flickr.com/photos/145472109@N04/32920934354) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
