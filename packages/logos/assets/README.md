# Product icon sources

The `gcp_*.svg` assets come from Google's official console icon archive linked
from [Google Cloud's icon library](https://cloud.google.com/icons). SVG styles
are inlined and definition IDs are prefixed so icons can render together without
sharing CSS selectors or masks.

The `kubernetes_*.svg` assets use the official unlabeled resource and node icons
from [kubernetes/community](https://github.com/kubernetes/community/tree/main/icons).
They are distributed under Apache-2.0; see [the license](kubernetes-LICENSE.txt).

The `upstash-redis.svg`, `upstash-vector.svg` and `upstash-qstash.svg` assets
are the product icons Upstash publishes at
`https://upstash.com/logo/<product>-icon.svg`, linked from its
[brand page](https://upstash.com/brand).

The `azure_*.svg` assets are Microsoft's Azure Architecture Icons (V25),
downloaded from the [Azure Architecture Center icon page](https://learn.microsoft.com/en-us/azure/architecture/icons/).
Microsoft permits their use in architectural diagrams, training materials and
documentation, and reserves all other rights. Each icon represents only the
Azure service it was made for, and the topology map shows the service name next
to it. The artwork is unchanged: the build removed the root size attributes and
prefixed the definition IDs with `l-azure-<service>-` so that icons can render
together.

The `opentelemetry.svg` asset is the OpenTelemetry project icon from the
[CNCF artwork repository](https://github.com/cncf/artwork/tree/main/projects/opentelemetry),
with its style element removed and a 48 by 48 size set.

The `mcp.svg` asset is the Model Context Protocol mark from [Simple Icons](https://simpleicons.org) (CC0), drawn in `currentColor` so it takes the text colour around it.

The `tanstack.svg` asset is from [Simple Icons](https://simpleicons.org) (CC0). `eve.svg` is from [vercel/eve](https://github.com/vercel/eve) (Apache-2.0), `litellm.svg` from [BerriAI/litellm](https://github.com/BerriAI/litellm) (MIT) and `oh_my_pi.svg` from [can1357/oh-my-pi](https://github.com/can1357/oh-my-pi) (MIT). TanStack, LiteLLM, Oh My Pi, LangGraph, LangSmith and Voyage are drawn in `currentColor`, so they take the text colour around them.
