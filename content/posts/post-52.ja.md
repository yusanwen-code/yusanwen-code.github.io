---
title: "同時に発生する減算処理を Redis の分散ロックで制御する"
slug: "post-52"
date: 2025-11-11T10:30:00+08:00
draft: false
image: /images/post-52-cover.jpg
tags: ["Redis", "分散ロック", "高並行処理"]
categories: ["分散システム"]
description: "決済基盤の課金処理に Redis ロックと Lua によるアトミックな減算を導入した。"
---

## 行ロックの限界

共通決済プラットフォームには動的課金エンジンがあり、注文の支払いが成功した後、加盟店のセット割り当てが差し引かれます。問題は、PC、ミニプログラム、OpenAPIの3つの端末で、同じ加盟店の割引が発生する可能性があることです。最初に`SELECT ... FOR UPDATE`の行ロックを使用していましたが、高並行状況下ではデータベース接続がすぐに満了し、APIの実時間が明らかに変動しました。

その後、私たちはRedisの分散ロックとLuaの原子演算を組み合わせるように変更しました。これにより、並行処理による負荷をMySQLからRedisに移しました。

## 加盟店ごとにロックし、減算は Lua で行う

ロックのキーは、加盟店の次元で設定されます。`lock:quota:{merchant_id}`。全体的なロックは不要です。ロックをかける際は、`SET key value NX PX 30000`という命令を使います。値はユニークなトークン（UUID）です。ロックを解除する際は、Luaスクリプトを使って値を比較し、他人のロックを誤って削除することを防ぎます。

限度額の減算処理自体も一部はLuaを使用しています。また、「残高の確認 + 減算」という処理を原子操作として実行することで、Redisコマンドを複数発行することを防ぎます。

実行時間が30秒を超える場合の対接エクスポートタスクについては、別途「ウォッチドッグ」による自動更新が行われます。

## ロックの取得、延長、解放

```go
const unlockScript = `
if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
else
    return 0
end`

type RedisLock struct {
    client redis.Cmdable
    key    string
    token  string
    ttl    time.Duration
}

func (l *RedisLock) TryLock(ctx context.Context) (bool, error) {
    ok, err := l.client.SetNX(ctx, l.key, l.token, l.ttl).Result()
    if err != nil || !ok {
        return false, err
    }
    go l.watchdog(ctx)
    return true, nil
}

func (l *RedisLock) Unlock(ctx context.Context) error {
    return l.client.Eval(ctx, unlockScript, []string{l.key}, l.token).Err()
}

func (l *RedisLock) watchdog(parent context.Context) {
    ticker := time.NewTicker(l.ttl / 3)
    defer ticker.Stop()
    for {
        select {
        case <-parent.Done():
            return
        case <-ticker.C:
            ok, _ := l.client.Expire(parent, l.key, l.ttl).Result()
            if !ok {
                return
            }
        }
    }
}
```

## 減算をアトミックに実行する

```go
const deductScript = `
local remain = tonumber(redis.call("HGET", KEYS[1], "remain"))
local need = tonumber(ARGV[1])
if remain == nil or remain < need then
    return -1
end
redis.call("HINCRBY", KEYS[1], "remain", -need)
return remain - need`

func DeductQuota(ctx context.Context, rdb redis.Cmdable, merchantID string, amount int64) (int64, error) {
    key := "quota:" + merchantID
    res, err := rdb.Eval(ctx, deductScript, []string{key}, amount).Result()
    if err != nil {
        return 0, err
    }
    code, _ := res.(int64)
    if code < 0 {
        return 0, ErrQuotaNotEnough
    }
    return code, nil
}
```

## A が B のロックを削除した事故

初期のロック解放では、`GET` と `DEL` の二つのステップが使用されました。一度、事故が発生しました：AサービスがTTLを超えて実行されたため、ロックが自動的に切れました。Bがそのロックを取得した後、Aがサービスを終了した際に、Bのロックも削除されました。Luaで値を比較するステップは、この事故を利用して実現されたもので、省略することはできません。

## フェイルオーバー時に残るリスク

シングルインスタンスのRedisロックは、マスター/スレーブの切り替え時にわずかな確率でロックが失われることがあります。統一決済プラットフォームは資金に関するシーンであり、私たちの基準は以下の通りです：Lua内での残高判断は引き続き行われ、最終的にはデータベースの照合結果が優先されます。ロックはコンパニオン制御のみを担い、正確性の唯一の源泉ではありません。強い一貫性が求められるシーンでは、Redlockを盲信するのではなく、etcd/ZooKeeperを考慮するべきです。

## その他の実装上の注意

番犬は必ずctxにバインドされている必要があり、ビジネスが終了したりパニックが発生したときには正常に退出できるようにする必要があります。そうでなければ、goroutineが漏れ出してしまいます。

ロックの粒度は merchant_id に基づいて決定され、これはグローバルロックの処理能力よりもはるかに高いです。しかし、特定のマーチャンターのホットスポットキーについては注意が必要です。あるマーチャンターのコンバーチブが特に高い場合は、さらにバケット分け（`quota:{merchant}:{shard}`）を行い、その後でデータを集約する必要があります。

TTLを業務のP99の約2倍に設定するのが安全です。長すぎると、異常な状況下でブロックされる可能性があります。短すぎると、予定より早く期限が切れることになります。

## ロックが適した場面 {#后来}

このプランには、いくつかの要素があります：ユニークなトークンとLuaによる解放、合理的なTTLとウォッチドッグ、細かい粒度のキー。しかし、より重要なのは心構えです：Redisのロックが主従切り替えなどの異常状況下で強制的な一貫性を持たないことを認識すること。資金システムでは、ロックは性能最適化のためのものであり、データベースのユニーク制約や定期的なチェックは、正確性のための基準です。

> カバー写真：[Horia Varlan / Flickr](https://www.flickr.com/photos/10361931@N06/4268291295) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
