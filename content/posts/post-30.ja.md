---
title: "KubeSphere によるコンテナ配備でリリース効率を80%改善"
slug: "post-30"
date: 2024-12-02T10:30:00+08:00
draft: false
image: /images/post-30-cover.jpg
tags: ["KubeSphere", "Docker", "Kubernetes"]
categories: ["DevOps"]
description: "コンテナのビルドから段階的な本番リリースまでの実践記録。"
---

## ロールバックを手作業に頼っていた頃

以前、私はAIデータプラットフォームのバックエンドアーキテクチャを担当していました。そのプラットフォームには、支払い、認証、データガバナンス、データセット管理、ナレッジベースのQ&Aなどのサービスが実行されていました。初期の段階では、すべてが仮想マシン上で実施されていました。ShellスクリプトとDocker Composeを使って管理していました。毎回のリリース時には、各マシンにSSHで接続し、イメージをダウンロードし、コンテナを再起動する必要がありました。このプロセスは面倒で、ミスも容易に発生しました。特にリトリート操作は、手間がかかっていました。リリースが頻繁に行われる時期には、開発と運用の両方が大変でした。

私たちは、KubeSphereに全体を移行することに決めました。目標は二つあります：リリースプロセスの標準化、自動化；リトリーレーションの時間を分単位に短縮することです。

## 一本のパイプライン

プロセス自体は複雑ではありません：コードをメインブランチにマージした後、GitLab CI（またはJenkins）がDockerビルドを実行し、イメージをプライベートレポジトリにプッシュします。その後、KubeSphere内の`Deployment`が新しいイメージを取得して、ローラースクロール更新を行います。

設定上、いくつかの点は意図的に選ばれている：

- Dockerfileでは、複数段階に分けてビルドを行います。コンパイル段階ではGoベースのイメージを使用し、実行段階ではAlpineを使用することで、イメージのサイズを小さくします。
- ローリングアップデートには`RollingUpdate`を使用します。`maxSurge=1`、`maxUnavailable=0`の設定で、公開期間中にサービスが中断することはありません。
- Liveness/Readinessプローフローの役割を分離する：健康チェックに失敗した場合は自動的に再起動し、準備が整っていないPodにはトラフィックを送らない。
- 設定とキーは ConfigMap + Secret を通じて管理され、環境変数やボリュームへのマウントは行わず、イメージには含まれません。
- グレー色の発行は、KubeSphereを基盤とし、Istioに基づいて行われます。トラフィックは比例して配布されます。

## イメージを小さくする方法

複数段階で構築された Dockerfile。例として、Goサービスを考えてみましょう：

```dockerfile
# 构建阶段
FROM golang:1.22-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o app ./cmd/server

# 运行阶段
FROM alpine:3.19
RUN apk --no-cache add ca-certificates tzdata
WORKDIR /app
COPY --from=builder /app/app .
EXPOSE 8080
ENTRYPOINT ["./app"]
```

## 無停止リリースのための三つの設定

デプロイメントのロールバック更新とプローラーの設定：

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: chat-api
  namespace: ai-platform
spec:
  replicas: 3
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  selector:
    matchLabels:
      app: chat-api
  template:
    spec:
      containers:
        - name: chat-api
          image: registry.example.com/ai/chat-api:v1.2.0
          ports:
            - containerPort: 8080
          resources:
            requests:
              cpu: "500m"
              memory: "512Mi"
            limits:
              cpu: "2"
              memory: "2Gi"
          livenessProbe:
            httpGet:
              path: /healthz
              port: 8080
            initialDelaySeconds: 10
            periodSeconds: 15
          readinessProbe:
            httpGet:
              path: /ready
              port: 8080
            initialDelaySeconds: 5
            periodSeconds: 10
          env:
            - name: DB_DSN
              valueFrom:
                secretKeyRef:
                  name: chat-api-secret
                  key: dsn
```

## CI でビルド、プッシュ、イメージ更新

CI内でイメージの断片を構築し、送信する：

```yaml
build-and-push:
  stage: deploy
  script:
    - docker build -t $REGISTRY/chat-api:$CI_COMMIT_SHORT_SHA .
    - docker login $REGISTRY -u $CI_USER -p $CI_PASS
    - docker push $REGISTRY/chat-api:$CI_COMMIT_SHORT_SHA
    - kubectl set image deployment/chat-api chat-api=$REGISTRY/chat-api:$CI_COMMIT_SHORT_SHA -n ai-platform
```

## 五つの落とし穴

ミゾイルのサイズが最初に予想外だった点です。最初はUbuntuの基本ミゾイルを使用していましたが、1個あたり600MB前後でした。Alpineに変更し、複数段階でビルドを行うことで、サイズが約20MBにまで減少し、取得速度も大幅に向上しました。注意すべき前提条件があります：Alpineではmusl libcを使用し、CGOに依存するライブラリは静的リンクでコンパイルされます。

二つ目の問題は、プローラー側にあります。livenessの`initialDelaySeconds`の値が短すぎて、Goサービスがまだ初期化されていない状態でクラッシュしてしまい、直接CrashLoopBackOffになってしまいます。その後、各サービスの実際の起動時間に応じて、10秒から15秒に調整しました。readinessはトラフィックの排除を担当しており、livenessの機能と混同しないようにしましょう。

リソースの制限は設けないといけない。リミットがないサービスは、他のノードとリソースを争うことになり、全体のノードが不安定になる可能性があります。私たちはリクエスト/リミットの規格を統一しました。具体的な数値は、開発環境でのテスト結果に基づいて決定されます。

グレー色には隠れたコストがあります。KubeSphereの金絲雀の発表はIstioに基づいていますが、初回の接続時にはSidecarを注入する際に、リクエストの遅延が約20ms増加しました。このような流動的な応答に対する影響は小さいですが、共通決済プラットフォームのような遅延に敏感なシーンでは、その影響を考慮する必要があります。

逆コンパイルはむしろ最も心配が少ない方法です。ロールバック更新では、前のReplicaSetがそのまま保持されます。問題がある場合は、`kubectl rollout undo`という一つのコマンドで、KubeSphereのコンソール上でもワンクリックで操作でき、基本的には5分以内に安定したバージョンに戻すことができます。

## 移行後のリリースとロールバック {#后来}

移行作業が完了した後、リリースは手動のSSHからCIによる自動実行に変わり、リリースの効率は約80%向上しました。障害のロールバックも5分以内で対応できます。また、新しい同僚が入社した場合、デプロイに関する文書を覚える必要がなくなります。KubeSphereのインターフェースを開くだけで、サービスのトポロジーがすぐに理解できます。

> カバー写真：[roger4336 / Flickr](https://www.flickr.com/photos/24736216@N07/5696972687) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
