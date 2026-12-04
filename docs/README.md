# Documentation

| Document | Read it when you want to… |
| --- | --- |
| [Architecture](architecture.md) | Understand the components, request flows, permission algorithm and data model |
| [Security & threat model](security.md) | Review trust boundaries, secret lifecycle, limitations and the production hardening checklist |
| [Application deployment](deployment-app.md) | Build, configure, reverse-proxy, verify, upgrade and troubleshoot the BFF + web bundle |
| [RAGFlow blueprint](deployment-ragflow.md) | Stand up RAGFlow v1.0.0 on Kubernetes with external middleware, promote images and operate it |
| [Infra runbook](../infra/ragflow/scripts/deploy/README.md) | Follow the original step-by-step middleware procedures (Chinese) |
| [Deployment record](../infra/ragflow/k8s/deploy-record-20261127.md) | Learn from the real deployment incidents and console pitfalls (Chinese, sanitised) |

## Reading paths

**Reviewer / hiring manager** → root [README](../README.md) → Architecture → Security →
deployment record.

**Engineer adopting the project** → root README → Application deployment → connect a real
RAGFlow → Architecture for the permission details.

**Platform engineer** → RAGFlow blueprint → Infra runbook → deployment record →
Security hardening checklist.
