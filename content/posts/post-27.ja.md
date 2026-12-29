---
title: "Temporal Worker でデータ品質ルールを自動検査する"
slug: "post-27"
date: 2024-10-16T10:30:00+08:00
draft: false
image: /images/post-27-cover.jpg
tags: ["Temporal", "ルールエンジン", "データ品質"]
categories: ["データ"]
description: "Temporal でデータ品質の検査手順を組み、設定から変更できるようにする。"
---

## ルールが増えて if-else で管理しきれなくなった

入庫される論文のメタデータには、一連の品質チェックが必要です。例えば、DOIの形式が正しいか、著者や機関が空かないか、要約の長さが適切か、引用関係が完全に成り立っているか、各フィールド間に矛盾がないか（例えば、発表年が現在の年より遅れていないか）などです。問題は、ルールが増え続け、異なるデータソースごとに厳格さが異なるため、硬式にif-else構造を使うのは長続きしないことです。

私たちは、ルールを設定として定義し、Temporalのスケジューリングを用いて実行します。通常の非同期タスクフレームワークよりもTemporalを選ぶ理由は、品質チェックが数分から数十分かかる可能性があるためです（StarRocksの大規模テーブル集約に関わる場合）。そのため、信頼性の高い再試行、タイムアウト、状態の永続性、および人の介入が必要です。Temporalは、このような長時間を要するワークフローに特化しています。

## ルールを設定に、検査を Workflow に移す

ルール定義には、quality_rules テーブルが存在します。このテーブルには、ルールのコード、名称、タイプ（not_null/regex/sql/custom）、パラメータ（正規表現、閾値、SQLテンプレート）、重大度（error/warning/info）、適用されるデータソースが記載されています。

各データセットが保存されると、Temporal Workflowが起動されます。プロセスは以下の通りです：

1. このデータセットで利用可能なルールのリストをロードします。
2. アクティビティを使用して、各種のチェックを並行して実行します。SQL系のルールはStarRocksに送信され、正規表現系の処理はワーカーのメモリ上で実行されます。
3. 結果の収集。エラーレベルの遮断は発行され、警告は記録されるが、実際には通過する。
4. 品質レポートを生成し、データの責任者に通知する。
5. エラーが発生した場合、ワークフローは一時停止し、人の手による修正や免除のサインを待ちます。サインが届いた後、再び作業を続けます。

アクティビティは排他的減算可能です：dataset_id + rule_codeを排他的減算キーとして使用し、結果はquality_resultsテーブルに記録されます。既に通過したルールは、再実行時に直接スキップされます。

## Workflow と Activity

Workflow：

```go
func QualityCheckWorkflow(ctx workflow.Context, datasetID int64) error {
    var rules []QualityRule
    if err := workflow.ExecuteActivity(ctx, LoadRulesActivity, datasetID).Get(ctx, &rules); err != nil {
        return err
    }

    // 并行执行所有规则
    futures := make(map[string]workflow.Future)
    for _, r := range rules {
        r := r
        ao := workflow.ActivityOptions{
            StartToCloseTimeout: 10 * time.Minute,
            RetryPolicy: &temporal.RetryPolicy{
                InitialInterval:    5 * time.Second,
                BackoffCoefficient: 2.0,
                MaximumAttempts:    3,
            },
        }
        ctx1 := workflow.WithActivityOptions(ctx, ao)
        futures[r.Code] = workflow.ExecuteActivity(ctx1, RunRuleActivity, datasetID, r)
    }

    var hasError bool
    for code, f := range futures {
        var result RuleResult
        if err := f.Get(ctx, &result); err != nil {
            workflow.GetLogger(ctx).Error("rule failed", "code", code, "err", err)
            hasError = true
            continue
        }
        if result.Severity == "error" && !result.Passed {
            hasError = true
        }
    }

    _ = workflow.ExecuteActivity(ctx, SaveReportActivity, datasetID).Get(ctx, nil)

    if hasError {
        // 等待人工修复或豁免信号
        var signal SignalData
        ch := workflow.GetSignalChannel(ctx, "quality-resolve")
        ch.Receive(ctx, &signal)
        if signal.Action != "exempt" {
            // 非豁免，重新跑检查
            return workflow.NewContinueAsNewError(ctx, QualityCheckWorkflow, datasetID)
        }
    }
    return workflow.ExecuteActivity(ctx, PublishDatasetActivity, datasetID).Get(ctx, nil)
}
```

アクティビティ内でのSQL関連のルールの実行：

```go
func RunRuleActivity(ctx context.Context, datasetID int64, r QualityRule) (RuleResult, error) {
    result := RuleResult{RuleCode: r.Code, Severity: r.Severity}
    switch r.Type {
    case "sql":
        var cnt int64
        query := renderSQL(r.Params.SQL, datasetID)
        // starrocksDB 是独立的 *sql.DB
        if err := starrocksDB.QueryRowContext(ctx, query).Scan(&cnt); err != nil {
            return result, err
        }
        result.Passed = cnt == 0
        result.Message = fmt.Sprintf("violation rows: %d", cnt)
    case "regex":
        // 在内存拉取样本校验，略
    }
    saveResult(datasetID, result)
    return result, nil
}
```

## 五つの落とし穴

最初の点は、Temporalのデフォルトの再試行です。Activityはデフォルトで無限に再試行されますので、必ずRetryPolicyを設定する必要があります。StarRocksが一時的に利用できない状況下では、SQLのチェックが失敗する可能性があります。3回の指数退避は十分ですが、それを超える場合は失敗とマークし、人間の監視下に置くべきです。無限に再試行するのは避けるべきです。

二つ目の問題は私にとって印象深いものでした：Workflow内ではtime.Sleepを直接使用することはできず、またgoroutineを使うこともできません。代わりにworkflow.Sleepやworkflow.Goを使用する必要があります。最初に書いた時は、Workflow内で通常のforループを使って状態をチェックしていましたが、リプレイ時には確実にエラーが発生し、長い時間をかけて問題を解決しました。

ルールの設定では、グレーゾーンもサポートされている必要があります。私たちはルールの「有効」オプションと適用可能なデータソースの範囲を追加しました。新しいルールは、まず「info」レベルで1週間実行され、誤報の発生を観察した後、警告またはエラーに昇格します。そうでなければ、誤報が多い新しいルールを導入すると、すぐにすべてのデータが遮断されてしまいます。

人工信号は、Temporalの強みです。データの責任者は内部ページで「免除」を選択し、バックエンドではSignalをワークフローに送り、プロセスはその後も続きます。Redis内で状態をリトリーネーションするよりも、ずっとスマートです。

最後の点は非常にシンプルです：SQLチェックはメインのMySQL上では実行されず、すべてStarRocksにルーティングされます。オンライントランザクションデータベースには手をつけないでください。

## 検査ルールを一つ追加する {#后来}

ルールを設定にまとめ、Temporalのオーケアに渡すと、新しいルールを追加するには、ただ一つの設定行とアクティビティの分岐を追加するだけで、リリースする必要はありません。持続性、再試行、シグナルなどのメカニズムにより、長時間かかる、人の手を要する検査プロセスがより信頼性の高いものになります。データガバナンスについても、「事後の対応」から「事前のチェックポイント」へと移行しています。

> カバー写真：[jitze / Flickr](https://www.flickr.com/photos/40648743@N00/1849093841) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
