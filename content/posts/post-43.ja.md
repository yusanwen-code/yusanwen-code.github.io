---
title: "S3 オブジェクトストレージへ文書とデータを高速に送る"
slug: "post-43"
date: 2025-06-23T10:30:00+08:00
draft: false
image: /images/post-43-cover.jpg
tags: ["S3", "オブジェクトストレージ", "アップロード"]
categories: ["ストレージ"]
description: "署名付き URL から分割アップロードまで、データセット管理での S3 活用例。"
---

## 大容量ファイルでバックエンドが限界に

データガバナンスサービスとデータセット管理サービスの2つのプロジェクトは、毎日多数の文書を受け取ります。それには、論文のPDF、Wordレポート、スキャンされたファイル、そしてベクトル化されたバイナリファイルが含まれます。以前は、クライアントにファイルを直接POSTしてもらい、後端で`io.Copy`を使ってMinIOにコピーしていました。ファイルが大きすぎると、後端のメモリや帯域を急激に消費し、Ginの`c.Request.Body`を使って100メガバイトのファイルを処理すると、OOMが発生することがあります。

権限の管理はまた別の問題です。データセットは異なるAppRoleチームに属しており、誰かがURLを手に入れても、そのデータをダウンロードすることはできません。当時の私の考えは、「アップロードチャネル」と「業務権限」を分離することでした。つまり、バックエンドは一時的な認証情報のみを発行し、クライアント側は直接S3にファイルを送り、ファイルがバケットに保存された後、バックエンドがメタデータを登録します。

## ファイル本体を業務バックエンドに通さない

核心はS3プレシジドURLです。クライアントはまず後端の「アップロード申請」インターフェースを呼び出し、後端はチームの割り当て、ファイルのサイズ、MIMEタイプを確認した後、有効期限付きのPUTURLを発行します。クライアントはそのURLを直接オブジェクトストレージに送ります。ビジネス後端は、この過程でビットストリームに触れることはありません。

一定の閾値を超えるファイル（私たちが設定した32MB）は、マルチパートアップロードによって処理されます。クライアントはまずUploadIDを申請し、各パートを同時にアップロードし、最後にCompleteリクエストを送信します。断続的な再アップロードや失敗時の再試行はすべてクライアント側で行われ、バックエンドの負荷が大幅に軽減されます。

## 署名付き URL と分割アップロードの実装

後端ではAWS SDK for Go v2を使用しており、MinIOや各クラウドメーカーのS3もこのAPIと互換性があります。

```go
// PresignClient 封装预签名逻辑
type PresignClient struct {
    s3 *s3.Client
    presign *s3.PresignClient
    bucket string
}

func (p *PresignClient) PresignPut(ctx context.Context, key, contentType string, size int64) (string, error) {
    input := &s3.PutObjectInput{
        Bucket:      aws.String(p.bucket),
        Key:         aws.String(key),
        ContentType: aws.String(contentType),
        // 服务端加密，防止桶策略误配导致明文泄露
        ServerSideEncryption: types.ServerSideEncryptionAes256,
    }
    // 15 分钟有效期，够大文件传完
    resp, err := p.presign.PresignPutObject(ctx, input,
        s3.WithPresignExpires(15*time.Minute))
    if err != nil {
        return "", err
    }
    return resp.URL, nil
}
```

ファイルを分割してアップロードする際の初期設定、および各パートに対して事前署名されたURLを発行する：

```go
// 申请分片上传
func (p *PresignClient) InitMultipart(ctx context.Context, key string) (string, error) {
    out, err := p.s3.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{
        Bucket: aws.String(p.bucket),
        Key:    aws.String(key),
    })
    if err != nil { return "", err }
    return *out.UploadId, nil
}

// 为每个 Part 生成预签名 URL
func (p *PresignClient) PresignPart(ctx context.Context, key, uploadID string, partNum int32) (string, error) {
    out, err := p.presign.PresignUploadPart(ctx, &s3.UploadPartInput{
        Bucket:     aws.String(p.bucket),
        Key:        aws.String(key),
        UploadId:   aws.String(uploadID),
        PartNumber: partNum,
    }, s3.WithPresignExpires(30*time.Minute))
    if err != nil { return "", err }
    return out.URL, nil
}
```

ヘルツループ層は、パラメータの検証と登録のみを行います：

```go
func (h *UploadHandler) ApplyUpload(ctx context.Context, c *app.RequestContext) {
    var req ApplyUploadReq
    if err := c.BindAndValidate(&req); err != nil { c.JSON(400, err); return }

    // 校验 AppRole 团队配额
    if err := h.quota.Check(ctx, req.TeamID, req.Size); err != nil {
        c.JSON(403, map[string]string{"msg": err.Error()}); return
    }

    key := buildKey(req.TeamID, req.FileName)
    url, err := h.presign.PresignPut(ctx, key, req.ContentType, req.Size)
    if err != nil { c.JSON(500, err); return }

    // 落一条"待确认"记录，回调后变正式
    h.meta.CreatePending(ctx, key, req.Size, req.TeamID)
    c.JSON(200, map[string]string{"url": url, "key": key})
}
```

## CORS、パートのサイズ、残された未完了パート

一つ目は CORS だ。ブラウザーから S3 に直接アップロードするには CORSRule が必要で、AllowedHeader で `Content-Type` と `x-amz-*` を許可しないとプリフライトに失敗する。最初は管理画面で `*` だけを設定したが、署名付きヘッダーを使う PUT がうまくいかなかった。調べると ExposeHeader に `ETag` がなく、フロントエンドから各パートの ETag を取得できずに Complete を送れなかった。

二つ目の問題は、ファイルの分割サイズです。S3では、最後のパートを除き、各パートのサイズが5MB以上であることが要求されます。サイズが小さすぎると、直接承認されない可能性があります。一方、サイズが大きすぎると、単一のパートを実行する際の再試行のコストが高くなります。私たちは最終的に8MBに固定し、ポンドワーカープoolを使用して、同時実行を5に制御しました。これにより、帯域をフルに活用しつつ、クライアントのネットワークカードの負荷をかけることなく実行できます。

第三は、孤児用のパーティションです。クライアント側が半分の処理を放棄した場合、UploadIDは自動的に消えることはなく、これらのパーティションはずっと課金されます。私たちは定期タスクを使って`ListMultipartUploads`をスキャンし、24時間以上完了しない場合は`AbortMultipartUpload`して処理を中止します。

ダウンロード側も同様に、事前に署名されたGET URLを使用します。ただし、私たちはもう一層の処理を追加しました：敏感なデータセットのURLには5分間の有効期限を設定し、URLにはダウンロード者のユーザーIDをクエリパラメータとして含めます。発行前に、バックエンドで再度RBAC権限をチェックします。

## データプレーンとコントロールプレーン

S3のプレコンディションデータのアップロードというのは、単に「データ面」と「制御面」を分けるということです。ビジネスバックエンドは認証やメタデータの処理のみを行い、バイトストリームは直接オブジェクトストレージに送られます。シャードアップロードや定期的なクリーニング機能を加えることで、データセット管理サービス内での多くの文書の並行処理が安定して行え、バックエンドのメモリや帯域使用量は、ファイルのサイズに応じて増加することはほとんどありません。

> カバー写真：[jdnx / Flickr](https://www.flickr.com/photos/21442511@N08/4423023837) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
