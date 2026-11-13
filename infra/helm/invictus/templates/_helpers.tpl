{{/* The image of a component, always by digest: `components.<app>.digest` has no default. */}}
{{- define "invictus.image" -}}
{{- $component := index .root.Values.components .app -}}
{{- printf "%s/invictus-app-%s@%s" .root.Values.image.registry .app (required (printf "components.%s.digest is required (sha256:…)" .app) $component.digest) -}}
{{- end -}}

{{/* Labels every object of one workload carries; the selector uses the last two. */}}
{{- define "invictus.labels" -}}
app.kubernetes.io/name: invictus
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
app.kubernetes.io/part-of: invictus
{{ include "invictus.selector" . }}
{{- end -}}

{{- define "invictus.selector" -}}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .name }}
{{- end -}}

{{/*
One workload as a hardened Deployment, with its Service when it has a public port.
Keys: root, name (the component's own name), app (image component), spec (replicas, resources, autoscaling,
disruption), env (map), secrets (Secret names mounted as files under /run/secrets), port (name, number, serve),
probe (port, live, ready).
*/}}
{{- define "invictus.workload" -}}
{{- $fullname := printf "%s-%s" .root.Release.Name .name | trunc 63 | trimSuffix "-" -}}
{{- $autoscaled := and .spec.autoscaling .spec.autoscaling.enabled -}}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ $fullname }}
  labels:
    {{- include "invictus.labels" . | nindent 4 }}
spec:
  {{- if not $autoscaled }}
  replicas: {{ .spec.replicas }}
  {{- end }}
  revisionHistoryLimit: 3
  selector:
    matchLabels:
      {{- include "invictus.selector" . | nindent 6 }}
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0
      maxSurge: 1
  template:
    metadata:
      labels:
        {{- include "invictus.labels" . | nindent 8 }}
    spec:
      automountServiceAccountToken: false
      enableServiceLinks: false
      # The images' entrypoint execs Node as PID 1, which reaps no children; a shared process namespace gives the pod a
      # reaping init (the pause container). Each pod runs one container, so nothing else is visible to it.
      shareProcessNamespace: true
      terminationGracePeriodSeconds: {{ .root.Values.terminationGracePeriodSeconds }}
      {{- with .root.Values.image.pullSecrets }}
      imagePullSecrets:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        runAsGroup: 1000
        fsGroup: 1000
        seccompProfile:
          type: RuntimeDefault
      # Soft: on a single node every replica lands there, on several they spread.
      affinity:
        podAntiAffinity:
          preferredDuringSchedulingIgnoredDuringExecution:
            - weight: 100
              podAffinityTerm:
                topologyKey: kubernetes.io/hostname
                labelSelector:
                  matchLabels:
                    {{- include "invictus.selector" . | nindent 20 }}
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              {{- include "invictus.selector" . | nindent 14 }}
      containers:
        - name: {{ .name }}
          image: {{ include "invictus.image" . }}
          imagePullPolicy: {{ .root.Values.image.pullPolicy }}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          env:
            - name: INVICTUS_ENV
              value: {{ required "environment is required (local, staging or production)" .root.Values.environment | quote }}
            {{- range $key, $value := .env }}
            {{- if ne (toString $value) "" }}
            - name: {{ $key }}
              value: {{ $value | quote }}
            {{- end }}
            {{- end }}
          ports:
            - name: {{ .port.name }}
              containerPort: {{ .port.number }}
            {{- if ne (int .probe.port) (int .port.number) }}
            - name: health
              containerPort: {{ .probe.port }}
            {{- end }}
          startupProbe:
            httpGet: { path: {{ .probe.live }}, port: {{ .probe.port }} }
            periodSeconds: 5
            failureThreshold: 12
          livenessProbe:
            httpGet: { path: {{ .probe.live }}, port: {{ .probe.port }} }
            periodSeconds: 10
            timeoutSeconds: 3
            failureThreshold: 3
          readinessProbe:
            httpGet: { path: {{ .probe.ready }}, port: {{ .probe.port }} }
            periodSeconds: 5
            timeoutSeconds: 3
            failureThreshold: 3
          resources:
            {{- toYaml .spec.resources | nindent 12 }}
          volumeMounts:
            - { name: tmp, mountPath: /tmp }
            {{- if .secrets }}
            - { name: secrets, mountPath: /run/secrets, readOnly: true }
            {{- end }}
      volumes:
        - name: tmp
          emptyDir: { sizeLimit: 64Mi }
        {{- if .secrets }}
        - name: secrets
          projected:
            # 0440: the group (fsGroup) reads the files, nobody else.
            defaultMode: 288
            sources:
              {{- range .secrets }}
              - secret: { name: {{ . | quote }} }
              {{- end }}
        {{- end }}
{{- if .port.serve }}
---
apiVersion: v1
kind: Service
metadata:
  name: {{ $fullname }}
  labels:
    {{- include "invictus.labels" . | nindent 4 }}
spec:
  type: ClusterIP
  selector:
    {{- include "invictus.selector" . | nindent 4 }}
  ports:
    - name: {{ .port.name }}
      port: {{ .port.number }}
      targetPort: {{ .port.name }}
{{- end }}
{{- if $autoscaled }}
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: {{ $fullname }}
  labels:
    {{- include "invictus.labels" . | nindent 4 }}
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: {{ $fullname }} }
  minReplicas: {{ .spec.autoscaling.minReplicas }}
  maxReplicas: {{ .spec.autoscaling.maxReplicas }}
  metrics:
    - type: Resource
      resource:
        name: cpu
        target: { type: Utilization, averageUtilization: {{ .spec.autoscaling.cpuUtilization }} }
{{- end }}
{{- $replicas := int .spec.replicas -}}
{{- if $autoscaled }}{{- $replicas = int .spec.autoscaling.minReplicas }}{{- end -}}
{{- if and .spec.disruptionBudget (gt (int $replicas) 1) }}
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: {{ $fullname }}
  labels:
    {{- include "invictus.labels" . | nindent 4 }}
spec:
  maxUnavailable: 1
  unhealthyPodEvictionPolicy: AlwaysAllow
  selector:
    matchLabels:
      {{- include "invictus.selector" . | nindent 6 }}
{{- end }}
{{- end -}}
