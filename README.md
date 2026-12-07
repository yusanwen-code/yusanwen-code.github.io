# 姚玉亮的网络日志

记录软件开发、AI 工具与个人项目。网站提供简体中文、English 和日本語界面。

[访问网站](https://yusanwen-code.github.io/)

## 本地预览

需要 Hugo **Extended** 和 Go。部署工作流使用 Hugo `0.165.0` 和 Go `1.23.3`。

```bash
git clone --recurse-submodules https://github.com/yusanwen-code/yusanwen-code.github.io.git
cd yusanwen-code.github.io
hugo server -D
```

打开 [http://localhost:1313/](http://localhost:1313/)。Hugo 首次构建时会下载 Bookshop 模块。

## 更新内容

- `content/posts/` 存放博客文章。英文和日文界面的文章页面沿用原始 Markdown。
- `content/projects/` 存放项目介绍。翻译使用同名的 `.en.md` 和 `.ja.md` 文件。
- `data/` 存放导航、作者和社交链接配置，`i18n/` 存放界面翻译。
- `layouts/` 和 `component-library/` 存放基于 Vonge 的页面模板和 Bookshop 组件。
- `hugo.toml` 配置站点地址、语言和内容目录。

创建文章：

```bash
hugo new content posts/my-new-post.md
```

文章模板默认设置 `draft: false`。写作期间可改为 `draft: true`，并用 `hugo server -D` 预览。

## 构建和部署

```bash
hugo --gc --minify
```

构建结果位于 `public/`。合并到 `main` 后，[部署工作流](.github/workflows/deploy.yml) 会自动构建并发布到 GitHub Pages。可在仓库的 **Actions** 页面查看发布结果。

[Vonge 许可证](licenses/Vonge.txt)
