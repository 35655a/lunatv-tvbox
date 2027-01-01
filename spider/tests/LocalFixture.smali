.class public Lcom/github/catvod/spider/LocalFixture;
.super Lcom/github/catvod/crawler/Spider;

.method public constructor <init>()V
    .registers 1
    invoke-direct {p0}, Lcom/github/catvod/crawler/Spider;-><init>()V
    return-void
.end method

.method public searchContent(Ljava/lang/String;ZLjava/lang/String;)Ljava/lang/String;
    .registers 5
    const-string v0, "{\"list\":[{\"vod_id\":\"local\",\"vod_name\":\"Local fixture\"}]}"
    return-object v0
.end method

.method public detailContent(Ljava/util/List;)Ljava/lang/String;
    .registers 3
    const-string v0, "{\"list\":[{\"vod_id\":\"local\",\"vod_name\":\"Local fixture\",\"vod_play_from\":\"demo\",\"vod_play_url\":\"Episode 1$fixture-1\"}]}"
    return-object v0
.end method

.method public playerContent(Ljava/lang/String;Ljava/lang/String;Ljava/util/List;)Ljava/lang/String;
    .registers 5
    const-string v0, "{\"parse\":0,\"url\":\"https://example.com/authorized-test.mp4\"}"
    return-object v0
.end method
