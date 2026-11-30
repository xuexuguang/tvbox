# TVBox 与影视仓订阅

聚合 TVBox 和影视仓配置，定时检测源并生成多仓订阅与单仓聚合。

[更新工作流](.github/workflows/update.yml) · [源清单](config/sources.json) · [站点设置](config/site_preferences.json)

## 打开管理页

在线入口是 [TVBox 源管理](https://xuexuguang.github.io/tvbox/manage/)。首次发布前，在仓库的 **Settings → Pages → Source** 选择 **GitHub Actions**。更新工作流生成订阅后会一并部署管理页和订阅文件。

需要在本地测试源时，在仓库根目录运行以下命令。

```bash
python3 -m pip install -r requirements.txt
python3 scripts/manage_server.py
```

**[打开 TVBox 源管理](http://127.0.0.1:8765/manage/)**

在页面上查看各源状态和延迟、测试单条源，或复制订阅地址。新增、编辑、删除和启用／禁用会先加入当前页面的草稿。可用「已禁用」筛选停用的源，停用期间仍可手动测试。

打开「站点管理」，按来源、名称或 `key` 查找站点。置顶的站点立即移到列表前面，可用同行的「上移」「下移」按钮调整顺序。切到「已置顶」可集中调整。单仓聚合统一置顶，多仓订阅按各仓分别置顶。命中全局过滤规则的站点显示「规则过滤」。

检查草稿后，点击页面顶部的「发布更改」。配置源和站点设置会合在同一次 GitHub 提交中。发布需要具有仓库写权限的 GitHub 令牌。订阅工作流完成后，在客户端重新加载订阅。

## 维护配置

| 想做什么 | 在哪里改 |
| --- | --- |
| 添加源、调整主备地址 | [源清单](config/sources.json)。地址按填写顺序尝试。 |
| 暂停或恢复配置源 | 每条源可选 `enabled`，默认启用。设为 `false` 后，下次更新会跳过抓取，并将该源及其子仓移出订阅和站点清单。已复制的独立源链接仍可读取上次生成的文件。全部禁用时生成空订阅。 |
| 跨来源隐藏站点 | [站点设置](config/site_preferences.json) 中的 `global_hidden`。每条规则按站点 `key` 或完整名称精确匹配，可保留备注和分类。 |
| 调整指定来源的站点 | 在「站点管理」操作，发布后写入同一文件的 `hidden` 和 `pinned`。按来源和原始 `key` 匹配，子仓另带 `warehouse`，隐藏优先生效。 |

提交源清单或站点设置到 `main` 会触发更新。[GitHub Actions](.github/workflows/update.yml) 也会在每天 **03:00、11:00、17:00（北京时间）** 定时运行，支持手动触发。

本地可运行 `python3 scripts/update.py`，生成结果写入 `outout_local/`。管理页优先读取本地生成的站点清单。

---

配置来自公开分享，仅供学习与个人使用，请勿商用。
