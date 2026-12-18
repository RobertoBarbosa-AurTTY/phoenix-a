---
name: Entrega
description: testes, commit e push ao finalizar uma demanda
# Troque para ticket-finalizado para rodar sempre que um ticket for finalizado
# (o Phoenix A pergunta antes). Outros: sempre, ticket-aberto, ticket-cancelado, manual.
quando: manual
# Computadores onde pode rodar (nomes do /sync), separados por vírgula; vazio = todos.
maquinas:
---
- $ git status --short
- Rode os testes do projeto (descubra o comando no package.json, Makefile etc.). Se algum falhar, pare e mostre o erro.
- Faça o commit das mudanças desta demanda com uma mensagem no padrão Conventional Commits, em português, citando o ticket.
- $ git push
