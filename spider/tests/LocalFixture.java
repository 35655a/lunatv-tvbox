package com.github.catvod.spider;
import com.github.catvod.crawler.Spider;
import java.util.List;
public class LocalFixture extends Spider {
  public String searchContent(String key,boolean quick,String pg) {
    if ("legacy".equals(key) || "empty".equals(key)) return "";
    if ("dns".equals(key)) throw new RuntimeException(new java.net.UnknownHostException("private"));
    if ("array".equals(key)) return "[{\"vod_id\":\"array-id\"}]";
    return "{\"list\":[{\"vod_id\":\"local\",\"vod_name\":\"Local fixture\"}]}";
  }
  public String searchContent(String key,boolean quick) {
    return "legacy".equals(key) ? "{\"list\":[{\"vod_id\":\"old\"}]}" : "";
  }
  public String detailContent(List<String> ids){
    return "{\"list\":[{\"vod_id\":\"local\",\"vod_name\":\"Local fixture\",\"vod_play_from\":\"demo\",\"vod_play_url\":\"Episode 1$fixture-1\"}]}";
  }
  public String playerContent(String flag,String id,List<String> vipFlags){
    return "{\"parse\":0,\"url\":\"https://example.com/authorized-test.mp4\"}";
  }
}
