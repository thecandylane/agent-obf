{{- define "gw.name" -}}{{ .Release.Name }}-agent-obf-gateway{{- end -}}
{{- define "gw.labels" -}}app.kubernetes.io/name: agent-obf-gateway
app.kubernetes.io/instance: {{ .Release.Name }}{{- end -}}
